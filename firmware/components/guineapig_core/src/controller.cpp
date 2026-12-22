#include "guineapig/controller.hpp"

#include <algorithm>
#include <utility>
#include <vector>

namespace guineapig {

namespace {

AudioTrigger toAudioTrigger(ActivationTrigger trigger) {
  switch (trigger) {
    case ActivationTrigger::button:
      return AudioTrigger::button;
    case ActivationTrigger::wake_word:
      return AudioTrigger::wake_word;
    case ActivationTrigger::ptt:
      return AudioTrigger::ptt;
    case ActivationTrigger::follow_up:
      return AudioTrigger::follow_up;
  }
  return AudioTrigger::button;
}

ResponseEndReason toResponseEndReason(ExchangeEnd end) {
  switch (end) {
    case ExchangeEnd::completed:
      return ResponseEndReason::completed;
    case ExchangeEnd::cancelled:
      return ResponseEndReason::cancelled;
    default:
      return ResponseEndReason::error;
  }
}

ClientOptions clientOptions(const ControllerConfig& config, std::function<int64_t()> now,
                            std::function<double()> random) {
  ClientOptions options;
  options.clientId = config.clientId;
  options.clientVersion = config.clientVersion;
  options.clientKind = ClientKind::device;
  options.getToken = config.getToken;
  options.getPersona = config.getPersona;
  options.capabilities = config.capabilities;
  options.getFailedUpdate = config.getFailedUpdate;
  options.now = std::move(now);
  options.random = std::move(random);
  return options;
}

}  // namespace

DeviceController::DeviceController(ControllerConfig config, Transport& transport,
                                   AudioPort& audio, SoundBank& sounds,
                                   std::function<int64_t()> now, std::function<double()> random,
                                   LogFn log)
    : config_(std::move(config)),
      audio_(audio),
      sounds_(sounds),
      now_(std::move(now)),
      random_(std::move(random)),
      log_(std::move(log)),
      client_(clientOptions(config_, now_, random_), transport, *this) {}

void DeviceController::log(const std::string& message) const {
  if (log_) log_(message);
}

// ---------- automat ----------

void DeviceController::dispatch(const DeviceEvent& event) {
  queue_.push_back(event);
  if (dispatching_) return;
  dispatching_ = true;
  while (!queue_.empty()) {
    const DeviceEvent next = std::move(queue_.front());
    queue_.pop_front();
    const DeviceState before = device_;
    DeviceStep step = deviceStep(before, next, DeviceOptions{config_.followUpMs > 0});
    device_ = step.state;
    if (device_.activity != before.activity || device_.network != before.network) {
      log("device: " + std::string(nameOf(before.activity)) + "/" +
          std::string(nameOf(before.network)) + " -> " +
          std::string(nameOf(device_.activity)) + "/" + std::string(nameOf(device_.network)) +
          " (" + std::string(nameOf(next.type)) + ")");
    }
    for (const DeviceAction& action : step.actions) run(action);
  }
  dispatching_ = false;
}

void DeviceController::run(const DeviceAction& action) {
  switch (action.type) {
    case ActionType::connect:
      if (config_.backendConfigured) {
        client_.connect();
      } else {
        log("backend URL not configured: staying offline");
      }
      return;
    case ActionType::disconnect:
      client_.disconnect();
      return;
    case ActionType::play_sound:
      playSound(action.sound);
      return;
    case ActionType::play_random_sound: {
      const double r = random_ ? random_() : 0.0;
      const auto count = kOfflineReactionSounds.size();
      const auto index = std::min(count - 1, static_cast<std::size_t>(r * count));
      playSound(kOfflineReactionSounds[index]);
      return;
    }
    case ActionType::stop_playback:
      audio_.stopPlayback();
      return;
    case ActionType::start_capture:
      resetDetector();
      if (!audio_.startCapture()) {
        log("microphone failed to start");
        dispatch(DeviceEvent::of(EventType::capture_failed));
      }
      return;
    case ActionType::stop_capture:
      audio_.stopCapture();
      return;
    case ActionType::send_audio_start:
      sendAudioStart(action.trigger, action.simulated);
      return;
    case ActionType::send_audio_end:
      client_.endUtterance(action.endReason);
      return;
    case ActionType::send_cancel:
      client_.cancel(action.cancelReason);
      return;
    case ActionType::arm_watchdog:
      armWatchdog(action.stage);
      return;
    case ActionType::clear_watchdog:
      watchdogDeadline_.reset();
      watchdogStage_.reset();
      return;
    case ActionType::play_radio:
      if (!config_.startRadio || !config_.startRadio(radioUrl_)) {
        log("radio failed to start");
        dispatch(DeviceEvent::of(EventType::radio_failed));
      }
      return;
    case ActionType::stop_radio:
      // Nejdřív zdroj, aby po umlčení nepřibyl další zvuk.
      if (config_.stopRadio) config_.stopRadio();
      audio_.stopPlayback();
      return;
  }
}

void DeviceController::playSound(LocalSound sound) {
  const std::optional<PcmView> pcm = sounds_.sound(sound);
  if (pcm && pcm->samples > 0) {
    std::vector<int16_t> samples(pcm->samples);
    for (std::size_t i = 0; i < samples.size(); ++i) samples[i] = pcm->sample(i);
    if (audio_.play(samples.data(), samples.size())) return;
  }
  // Bez zvuku by morče čekalo na playback_done navždy.
  log("cannot play sound " + std::string(nameOf(sound)));
  dispatch(DeviceEvent::of(EventType::playback_done));
}

void DeviceController::armWatchdog(WatchdogStage stage) {
  watchdogStage_ = stage;
  watchdogDeadline_ = now_() + watchdogMs(stage, client_.limits());
}

void DeviceController::sendAudioStart(ActivationTrigger trigger, bool simulated) {
  exchangeId_ = client_.startUtterance(toAudioTrigger(trigger), simulated);
  if (!exchangeId_) {
    log("cannot start exchange: backend not connected");
    dispatch(DeviceEvent::responseEnd(ResponseEndReason::error));
  }
}

void DeviceController::resetDetector() {
  // Další otázka čeká na řeč podle nastavení konverzace, poslech po aktivaci noSpeechMs.
  SilenceDetectorOptions options;
  options.speechThreshold = config_.speechThreshold;
  options.silenceMs = config_.silenceMs;
  options.noSpeechTimeoutMs =
      device_.trigger == ActivationTrigger::follow_up ? config_.followUpMs : config_.noSpeechMs;
  detector_ = SilenceDetector(options);
}

// ---------- vstupy ----------

void DeviceController::onCaptured(const int16_t* samples, std::size_t count) {
  if (!exchangeId_ || client_.exchangeId() != exchangeId_) return;
  if (client_.exchangeState() != ExchangeState::listening) return;
  // Při dosažení maxUtteranceMs klient promluvu ukončil sám (audio_ended max_length).
  if (!client_.sendAudio(samples, count)) return;
  // Konec promluvy po tichu a poslech bez řeči hlásí detektor; push-to-talk končí ručně.
  if (!device_.autoEnd) return;
  const double durationMs = static_cast<double>(count) * 1000.0 / kAudioSampleRate;
  switch (detector_.push(pcmRms(samples, count), durationMs)) {
    case SilenceResult::silence:
      dispatch(DeviceEvent::of(EventType::silence));
      return;
    case SilenceResult::no_speech:
      dispatch(DeviceEvent::of(EventType::no_speech));
      return;
    case SilenceResult::none:
      return;
  }
}

void DeviceController::tick() {
  client_.tick();
  if (watchdogDeadline_ && now_() >= *watchdogDeadline_) {
    const WatchdogStage stage = watchdogStage_.value_or(WatchdogStage::processing);
    watchdogDeadline_.reset();
    watchdogStage_.reset();
    log("watchdog expired: " + std::string(nameOf(stage)));
    dispatch(DeviceEvent::of(EventType::watchdog));
  }
  if (connection_ == ConnectionState::standby && device_.activity == Activity::idle &&
      now_() - lastWelcomeAt_ >= kDailyCheckMs) {
    lastWelcomeAt_ = now_();
    log("daily check: connecting");
    client_.connect();
  }
}

std::optional<int64_t> DeviceController::nextDeadline() const {
  const std::optional<int64_t> clientDeadline = client_.nextDeadline();
  if (!watchdogDeadline_) return clientDeadline;
  if (!clientDeadline) return watchdogDeadline_;
  return std::min(*clientDeadline, *watchdogDeadline_);
}

// ---------- klient protokolu ----------

void DeviceController::onConnection(ConnectionState state, std::string_view detail,
                                    std::optional<int64_t> retryInMs) {
  const ConnectionState previous = connection_;
  connection_ = state;
  std::string message = "connection: " + std::string(nameOf(state));
  if (!detail.empty()) message += " (" + std::string(detail) + ")";
  if (retryInMs) message += ", retry in " + std::to_string(*retryInMs) + " ms";
  log(message);
  dispatch(DeviceEvent::of(networkEvent(previous, state, detail)));
}

void DeviceController::onWelcome(const WelcomeMessage& welcome) {
  log("welcome: session " + welcome.sessionId + ", mode " + std::string(nameOf(welcome.mode)));
  lastWelcomeAt_ = now_();
  if (config_.onWelcome) config_.onWelcome();
}

void DeviceController::onFirmwareUpdate(const FirmwareUpdateMessage& update) {
  if (config_.onFirmwareUpdate) config_.onFirmwareUpdate(update);
}

void DeviceController::onExchange(const ExchangeEvent& event) {
  const bool own = exchangeId_ && !event.exchangeId.empty() && event.exchangeId == *exchangeId_;
  switch (event.type) {
    case ExchangeEvent::Type::audio_ended:
      if (own && event.endReason == AudioEndReason::max_length) {
        dispatch(DeviceEvent::of(EventType::max_length));
      }
      return;
    case ExchangeEvent::Type::response_start:
      // „Já jsem babička“: osobnost si pamatuje zařízení a posílá ji v hello.
      if (own && event.persona && config_.setPersona) config_.setPersona(*event.persona);
      return;
    case ExchangeEvent::Type::local_sound:
      if (own && event.volume && config_.setVolume) config_.setVolume(*event.volume);
      if (own) dispatch(DeviceEvent::localSound(event.sound));
      return;
    case ExchangeEvent::Type::radio:
      if (!own) return;
      log("radio: " + event.stationName);
      radioUrl_ = event.url;
      dispatch(DeviceEvent::of(EventType::radio));
      return;
    case ExchangeEvent::Type::ended:
      // Ztrátu spojení automat zná ze síťové události.
      if (own && event.end != ExchangeEnd::connection_lost) {
        dispatch(DeviceEvent::responseEnd(toResponseEndReason(event.end)));
      }
      return;
    case ExchangeEvent::Type::error:
      if (event.error) {
        log("server error " + std::string(nameOf(event.error->code)) + ": " +
            event.error->message);
      }
      return;
    default:
      return;
  }
}

void DeviceController::onAudio(std::string_view exchangeId, const uint8_t* data,
                               std::size_t size) {
  if (!exchangeId_ || exchangeId != *exchangeId_) return;
  dispatch(DeviceEvent::of(EventType::response_audio));
  if (device_.activity != Activity::responding) return;
  std::vector<int16_t> samples(size / 2);
  for (std::size_t i = 0; i < samples.size(); ++i) {
    const auto value = static_cast<uint16_t>(data[i * 2] | (data[i * 2 + 1] << 8));
    samples[i] = static_cast<int16_t>(value);
  }
  if (!samples.empty()) audio_.play(samples.data(), samples.size());
}

}  // namespace guineapig
