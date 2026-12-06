// NELADĚNO, VYŽADUJE DESKU (fáze 4). Viz websocket_transport.hpp.
#include "guineapig/websocket_transport.hpp"

#include <algorithm>
#include <utility>

#include "esp_crt_bundle.h"
#include "esp_log.h"
#include "esp_websocket_client.h"
#include "freertos/FreeRTOS.h"
#include "guineapig/constants.hpp"

namespace guineapig {

namespace {

constexpr const char* kTag = "ws";
constexpr int kOpContinuation = 0x0;
constexpr int kOpText = 0x1;
constexpr int kOpBinary = 0x2;
/** Kód, když se spojení ukončí bez zavíracího rámce (jako `close` v prohlížeči). */
constexpr int kAbnormalClosure = 1006;
/** Zavírací rámec přišel, ale bez kódu. */
constexpr int kNoStatusReceived = 1005;
/** Délka důvodu v zavíracím rámci (RFC 6455: 125 bajtů včetně kódu). */
constexpr std::size_t kMaxCloseReason = 123;
constexpr TickType_t kSendTimeout = pdMS_TO_TICKS(2000);
constexpr TickType_t kCloseTimeout = pdMS_TO_TICKS(1000);

}  // namespace

/** Stav jednoho spojení. Skládání zpráv běží jen v úloze esp_websocket_client. */
struct WebSocketTransport::Connection {
  WebSocketTransport* owner = nullptr;
  uint32_t id = 0;
  esp_websocket_client_handle_t handle = nullptr;
  std::string message;
  int opcode = -1;
  bool dropping = false;
  bool closedReported = false;

  void post(TransportEvent&& event) {
    event.connection = id;
    owner->sink_(std::move(event));
  }

  void onData(const esp_websocket_event_data_t& data) {
    const int op = data.op_code;
    if (op != kOpText && op != kOpBinary && op != kOpContinuation) return;  // ping/pong/close
    const bool frameStart = data.payload_offset == 0;
    if (frameStart && op != kOpContinuation) {
      message.clear();
      opcode = op;
      dropping = false;
    }
    if (opcode < 0) return;  // pokračování bez začátku zprávy
    if (!dropping && data.data_len > 0) {
      const auto size = static_cast<std::size_t>(data.data_len);
      if (message.size() + size > static_cast<std::size_t>(kMaxFrameBytes)) {
        ESP_LOGW(kTag, "zpráva větší než %d bajtů, zahazuji", static_cast<int>(kMaxFrameBytes));
        dropping = true;
        message.clear();
      } else {
        message.append(data.data_ptr, size);
      }
    }
    const bool frameEnd = data.payload_offset + data.data_len >= data.payload_len;
    if (!frameEnd || !data.fin) return;
    if (!dropping) {
      TransportEvent event;
      event.type = opcode == kOpText ? TransportEvent::Type::text : TransportEvent::Type::binary;
      event.payload = std::move(message);
      post(std::move(event));
    }
    message.clear();
    opcode = -1;
    dropping = false;
  }

  void onClosed(int code) {
    if (closedReported) return;
    closedReported = true;
    TransportEvent event;
    event.type = TransportEvent::Type::closed;
    event.closeCode = code;
    post(std::move(event));
  }
};

WebSocketTransport::WebSocketTransport(std::string url, std::function<bool()> networkReady,
                                       Sink sink)
    : url_(std::move(url)), networkReady_(std::move(networkReady)), sink_(std::move(sink)) {}

WebSocketTransport::~WebSocketTransport() { release(); }

bool WebSocketTransport::open() {
  release();
  if (url_.empty()) return false;
  if (networkReady_ && !networkReady_()) return false;

  auto connection = std::make_unique<Connection>();
  connection->owner = this;
  connection->id = nextId_++;
  if (nextId_ == 0) nextId_ = 1;

  esp_websocket_client_config_t config = {};
  config.uri = url_.c_str();
  // Reconnect a backoff řídí ProtocolClient, ne knihovna.
  config.disable_auto_reconnect = true;
  config.crt_bundle_attach = esp_crt_bundle_attach;
  config.buffer_size = 4096;
  config.task_stack = 6144;
  config.network_timeout_ms = 10000;

  connection->handle = esp_websocket_client_init(&config);
  if (connection->handle == nullptr) {
    ESP_LOGE(kTag, "esp_websocket_client_init selhal");
    return false;
  }
  esp_websocket_register_events(connection->handle, WEBSOCKET_EVENT_ANY,
                                &WebSocketTransport::onEvent, connection.get());
  connection_ = std::move(connection);
  if (esp_websocket_client_start(connection_->handle) != ESP_OK) {
    ESP_LOGE(kTag, "esp_websocket_client_start selhal");
    release();
    return false;
  }
  return true;
}

void WebSocketTransport::close(int code, std::string_view reason) {
  if (!connection_) return;
  if (esp_websocket_client_is_connected(connection_->handle)) {
    const std::size_t length = std::min(reason.size(), kMaxCloseReason);
    // Blokuje nejvýš kCloseTimeout (čeká na odpověď serveru), pak spojení utne.
    esp_websocket_client_close_with_code(connection_->handle, code, reason.data(),
                                         static_cast<int>(length), kCloseTimeout);
  }
  release();
}

bool WebSocketTransport::sendText(std::string_view text) {
  if (!open_ || !connection_) return false;
  return esp_websocket_client_send_text(connection_->handle, text.data(),
                                        static_cast<int>(text.size()), kSendTimeout) >= 0;
}

bool WebSocketTransport::sendBinary(const uint8_t* data, std::size_t size) {
  if (!open_ || !connection_) return false;
  return esp_websocket_client_send_bin(connection_->handle, reinterpret_cast<const char*>(data),
                                       static_cast<int>(size), kSendTimeout) >= 0;
}

bool WebSocketTransport::accept(const TransportEvent& event) {
  if (!connection_ || event.connection != connection_->id) return false;
  if (event.type == TransportEvent::Type::opened) {
    open_ = true;
  } else if (event.type == TransportEvent::Type::closed) {
    release();
  }
  return true;
}

void WebSocketTransport::release() {
  open_ = false;
  if (!connection_) return;
  // Zastaví úlohu knihovny (počká na ni) a uvolní klienta. Nesmí se volat z události knihovny.
  esp_websocket_client_destroy(connection_->handle);
  connection_.reset();
}

void WebSocketTransport::onEvent(void* arg, const char* /*base*/, int32_t id, void* data) {
  auto* connection = static_cast<Connection*>(arg);
  const auto* event = static_cast<const esp_websocket_event_data_t*>(data);
  switch (id) {
    case WEBSOCKET_EVENT_CONNECTED: {
      TransportEvent opened;
      opened.type = TransportEvent::Type::opened;
      connection->post(std::move(opened));
      break;
    }
    case WEBSOCKET_EVENT_DATA:
      if (event != nullptr) connection->onData(*event);
      break;
    case WEBSOCKET_EVENT_CLOSED: {
      // Server poslal zavírací rámec (např. 4005 standby nebo 4006 renew).
      const int code = event != nullptr ? event->close_status_code : 0;
      connection->onClosed(code != 0 ? code : kNoStatusReceived);
      break;
    }
    case WEBSOCKET_EVENT_DISCONNECTED: {
      const int code = event != nullptr ? event->close_status_code : 0;
      connection->onClosed(code != 0 ? code : kAbnormalClosure);
      break;
    }
    case WEBSOCKET_EVENT_ERROR:
      ESP_LOGW(kTag, "chyba spojení (typ %d)",
               event != nullptr ? static_cast<int>(event->error_handle.error_type) : -1);
      break;
    default:
      break;
  }
}

}  // namespace guineapig
