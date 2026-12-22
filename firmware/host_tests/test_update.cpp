// Aktualizace firmwaru na dálku: kdy se stahuje, přepíná, potvrzuje a vrací (PROTOCOL.md 4.7).
#include <doctest/doctest.h>

#include <string>
#include <vector>

#include "fakes.hpp"
#include "guineapig/controller.hpp"
#include "guineapig/update.hpp"

using namespace guineapig;

namespace {

class FakeFirmware : public FirmwarePort {
 public:
  bool startDownload(const FirmwareUpdateMessage& update) override {
    started.push_back(update.version);
    return startWorks;
  }
  void cancelDownload() override { ++cancelled; }
  bool activate() override {
    ++activated;
    return activateWorks;
  }
  void restart() override { ++restarted; }
  void confirmRunning() override { ++confirmed; }
  void rollBack() override { ++rolledBack; }

  bool startWorks = true;
  bool activateWorks = true;
  std::vector<std::string> started;
  int cancelled = 0;
  int activated = 0;
  int restarted = 0;
  int confirmed = 0;
  int rolledBack = 0;
};

struct Harness {
  explicit Harness(const std::string& running = "0.2.0", bool unconfirmed = false,
                   test::MemorySettings stored = {})
      : settings(std::move(stored)),
        updates(running, unconfirmed, settings, firmware, [this] { return now; }) {}

  void idleFor(int64_t ms) {
    updates.tick(true);
    now += ms;
    updates.tick(true);
  }
  /** Nabídka, klid a hotové stahování. */
  void download(const std::string& id = "u1", const std::string& version = "0.3.0") {
    updates.onOffer({id, version});
    idleFor(kUpdateIdleMs);
    updates.onDownload(DownloadResult::ok);
  }

  int64_t now = 1000;
  test::MemorySettings settings;
  FakeFirmware firmware;
  UpdateManager updates;
};

}  // namespace

TEST_CASE("update: firmware version format and download address") {
  for (const char* good : {"0.2.0", "10.20.30"}) CHECK(isFirmwareVersion(good));
  for (const char* bad : {"", "0.2", "0.2.", ".2.0", "0..2", "0.2.0.1", "v0.2.0", "0.2.0-rc1",
                          "../0.2.0", "0.2.0/..", "1.1.111111111111111111111111111111"}) {
    INFO(bad);
    CHECK_FALSE(isFirmwareVersion(bad));
  }
  CHECK(firmwareUrl("https://example.org/releases/download", "0.3.0") ==
        "https://example.org/releases/download/firmware-v0.3.0/guineapig.bin");
}

TEST_CASE("update: downloads only after a quiet while, then activates and restarts") {
  Harness h;
  h.idleFor(kUpdateIdleMs);
  CHECK(h.firmware.started.empty());

  h.updates.tick(false);
  h.updates.onOffer({"u1", "0.3.0"});
  h.idleFor(kUpdateIdleMs - 1);
  CHECK(h.firmware.started.empty());
  h.now += 1;
  h.updates.tick(true);
  CHECK(h.firmware.started == std::vector<std::string>{"0.3.0"});
  h.idleFor(kUpdateIdleMs);
  CHECK(h.firmware.started.size() == 1);

  h.updates.onDownload(DownloadResult::ok);
  // Mezitím si někdo povídá: s restartem se počká.
  h.updates.tick(false);
  CHECK(h.firmware.restarted == 0);
  h.updates.tick(true);
  CHECK(h.firmware.activated == 0);
  h.idleFor(kUpdateIdleMs);
  CHECK(h.firmware.activated == 1);
  CHECK(h.firmware.restarted == 1);
  CHECK(h.settings.values.at("update_id") == "u1");
  CHECK(h.settings.values.at("update_ver") == "0.3.0");
}

TEST_CASE("update: the running version and a repeated offer change nothing") {
  Harness h;
  h.updates.onOffer({"u1", "0.2.0"});
  h.idleFor(kUpdateIdleMs);
  CHECK(h.firmware.started.empty());

  h.updates.onOffer({"u2", "0.3.0"});
  h.idleFor(kUpdateIdleMs);
  h.updates.onOffer({"u2", "0.3.0"});
  h.idleFor(kUpdateIdleMs);
  CHECK(h.firmware.started.size() == 1);
  CHECK(h.firmware.cancelled == 0);
}

TEST_CASE("update: using the toy interrupts the download, it starts again later") {
  Harness h;
  h.updates.onOffer({"u1", "0.3.0"});
  h.idleFor(kUpdateIdleMs);
  h.updates.tick(false);
  h.updates.tick(false);
  CHECK(h.firmware.cancelled == 1);
  h.updates.onDownload(DownloadResult::cancelled);
  h.idleFor(kUpdateIdleMs);
  CHECK(h.firmware.started.size() == 2);
  // Stahování doběhlo dřív, než si všimlo zrušení: výsledek se zahodí a stáhne se znovu.
  h.updates.tick(false);
  h.updates.onDownload(DownloadResult::ok);
  h.idleFor(kUpdateIdleMs);
  CHECK(h.firmware.started.size() == 3);
  CHECK(h.firmware.restarted == 0);
  CHECK_FALSE(h.updates.failedUpdate());
}

TEST_CASE("update: a newly approved version replaces the one in progress") {
  Harness h;
  h.updates.onOffer({"u1", "0.3.0"});
  h.idleFor(kUpdateIdleMs);
  h.updates.onOffer({"u2", "0.4.0"});
  CHECK(h.firmware.cancelled == 1);
  h.updates.onDownload(DownloadResult::cancelled);
  h.idleFor(kUpdateIdleMs);
  CHECK(h.firmware.started == std::vector<std::string>{"0.3.0", "0.4.0"});
  h.updates.onDownload(DownloadResult::ok);
  h.updates.onOffer({"u3", "0.5.0"});
  h.idleFor(kUpdateIdleMs);
  CHECK(h.firmware.activated == 0);
  CHECK(h.firmware.started.back() == "0.5.0");
}

TEST_CASE("update: a failed download is retried and then reported") {
  Harness h;
  h.updates.onOffer({"u1", "0.3.0"});
  h.idleFor(kUpdateIdleMs);
  for (int attempt = 1; attempt < kUpdateMaxAttempts; ++attempt) {
    h.updates.onDownload(DownloadResult::failed);
    CHECK_FALSE(h.updates.failedUpdate());
    h.idleFor(kUpdateRetryMs - 1);
    CHECK(h.firmware.started.size() == static_cast<std::size_t>(attempt));
    h.idleFor(1);
    CHECK(h.firmware.started.size() == static_cast<std::size_t>(attempt) + 1);
  }
  h.updates.onDownload(DownloadResult::failed);
  REQUIRE(h.updates.failedUpdate());
  CHECK(h.updates.failedUpdate()->reason == UpdateFailureReason::download);
  CHECK(h.updates.failedUpdate()->version == "0.3.0");
  h.idleFor(kUpdateRetryMs);
  CHECK(h.firmware.started.size() == static_cast<std::size_t>(kUpdateMaxAttempts));
  // Další připojení přinese stejnou nabídku a zkouší se znovu.
  h.updates.onOffer({"u1", "0.3.0"});
  h.idleFor(kUpdateIdleMs);
  CHECK(h.firmware.started.size() == static_cast<std::size_t>(kUpdateMaxAttempts) + 1);
}

TEST_CASE("update: a damaged image is not used and leaves no trace of a rollback") {
  Harness h;
  h.firmware.activateWorks = false;
  h.download();
  h.idleFor(kUpdateIdleMs);
  CHECK(h.firmware.activated == 1);
  CHECK(h.firmware.restarted == 0);
  CHECK(h.settings.values.empty());
}

TEST_CASE("update: the new version is confirmed only after it reaches the backend") {
  test::MemorySettings stored;
  stored.values = {{"update_id", "u1"}, {"update_ver", "0.3.0"}, {"volume", "6"}};
  SUBCASE("connected") {
    Harness h("0.3.0", true, stored);
    CHECK_FALSE(h.updates.failedUpdate());
    h.idleFor(kUpdateConfirmMs - 1);
    CHECK(h.firmware.confirmed == 0);
    h.updates.onWelcome();
    h.updates.onWelcome();
    CHECK(h.firmware.confirmed == 1);
    CHECK(h.settings.values == std::map<std::string, std::string>{{"volume", "6"}});
    h.idleFor(kUpdateConfirmMs);
    CHECK(h.firmware.rolledBack == 0);
  }
  SUBCASE("never connected") {
    Harness h("0.3.0", true, stored);
    h.idleFor(kUpdateConfirmMs);
    h.idleFor(kUpdateConfirmMs);
    CHECK(h.firmware.rolledBack == 1);
    CHECK(h.firmware.confirmed == 0);
  }
  SUBCASE("the previous version came back") {
    Harness h("0.2.0", false, stored);
    REQUIRE(h.updates.failedUpdate());
    CHECK(h.updates.failedUpdate()->reason == UpdateFailureReason::rolled_back);
    CHECK(h.updates.failedUpdate()->updateId == "u1");
    h.updates.onWelcome();
    h.updates.onOffer({"u1", "0.3.0"});
    h.idleFor(kUpdateIdleMs);
    CHECK(h.firmware.started.empty());
    // Nové potvrzení v administraci má nové ID a zkusí se.
    h.updates.onOffer({"u2", "0.3.0"});
    h.idleFor(kUpdateIdleMs);
    CHECK(h.firmware.started.size() == 1);
  }
}

TEST_CASE("update: controller reports capabilities and passes the offer on") {
  int64_t now = 5000;
  test::FakeTransport transport;
  test::FakeAudio audio;
  test::FakeSounds sounds;
  std::vector<std::string> offered;
  int welcomes = 0;
  ControllerConfig config;
  config.backendConfigured = true;
  config.clientId = "atom-1";
  config.clientVersion = "0.2.0";
  config.capabilities = {"firmware_update"};
  config.getFailedUpdate = [] {
    return FailedUpdate{"u0", "0.1.9", UpdateFailureReason::rolled_back};
  };
  config.onFirmwareUpdate = [&](const FirmwareUpdateMessage& u) { offered.push_back(u.version); };
  config.onWelcome = [&] { ++welcomes; };
  DeviceController controller(config, transport, audio, sounds, [&] { return now; },
                              [] { return 0.0; });
  controller.dispatch(DeviceEvent::of(EventType::power_on));
  transport.isOpenNow = true;
  controller.client().handleOpen();
  const auto* hello = transport.last<HelloMessage>();
  REQUIRE(hello != nullptr);
  CHECK(hello->capabilities == std::vector<std::string>{"firmware_update"});
  REQUIRE(hello->failedUpdate);
  CHECK(hello->failedUpdate->version == "0.1.9");
  controller.client().handleText(test::welcomeJson(1000000));
  CHECK(welcomes == 1);
  controller.client().handleText(
      R"({"type":"firmware_update","updateId":"u1","version":"0.3.0"})");
  CHECK(offered == std::vector<std::string>{"0.3.0"});

  // Úsporný režim: po dni bez použití se zařízení samo ohlásí.
  controller.client().handleClosed(close_code::kStandby, "idle");
  CHECK(controller.state().network == Network::standby);
  now += kDailyCheckMs - 1;
  controller.tick();
  CHECK(transport.opened == 1);
  now += 1;
  controller.tick();
  CHECK(transport.opened == 2);
  CHECK(controller.state().activity == Activity::idle);
  CHECK(audio.played.empty());
}
