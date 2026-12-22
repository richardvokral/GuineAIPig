// Falešné adaptéry pro hostové testy klienta a řadiče.
#pragma once

#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "guineapig/codec.hpp"
#include "guineapig/controller.hpp"
#include "guineapig/ports.hpp"

namespace test {

/** Falešné WebSocket spojení ovládané testem. */
class FakeTransport : public guineapig::Transport {
 public:
  bool open() override {
    ++opened;
    openState = available;
    return available;
  }
  void close(int code, std::string_view) override {
    closedWith = code;
    isOpenNow = false;
  }
  bool isOpen() const override { return isOpenNow; }
  bool sendText(std::string_view text) override {
    text_.emplace_back(text);
    return true;
  }
  bool sendBinary(const uint8_t* data, std::size_t size) override {
    binary.emplace_back(data, data + size);
    return true;
  }

  /** Odeslané JSON zprávy (dekódované). */
  std::vector<guineapig::ClientMessage> json() const {
    std::vector<guineapig::ClientMessage> out;
    for (const std::string& raw : text_) {
      auto decoded = guineapig::decodeClientMessage(raw);
      if (decoded.ok()) out.push_back(*decoded.message);
    }
    return out;
  }

  template <typename T>
  const T* last() const {
    if (text_.empty()) return nullptr;
    lastDecoded_ = guineapig::decodeClientMessage(text_.back()).message;
    return lastDecoded_ ? std::get_if<T>(&*lastDecoded_) : nullptr;
  }

  const std::vector<std::string>& text() const { return text_; }

  std::size_t binaryBytes() const {
    std::size_t total = 0;
    for (const auto& frame : binary) total += frame.size();
    return total;
  }

  bool available = true;
  bool openState = false;
  bool isOpenNow = false;
  int opened = 0;
  std::optional<int> closedWith;
  std::vector<std::vector<uint8_t>> binary;

 private:
  std::vector<std::string> text_;
  mutable std::optional<guineapig::ClientMessage> lastDecoded_;
};

class FakeAudio : public guineapig::AudioPort {
 public:
  bool startCapture() override {
    capturing = true;
    return captureWorks;
  }
  void stopCapture() override { capturing = false; }
  bool play(const int16_t* samples, std::size_t count) override {
    played.emplace_back(samples, samples + count);
    return true;
  }
  void stopPlayback() override { ++stopped; }

  bool captureWorks = true;
  bool capturing = false;
  int stopped = 0;
  std::vector<std::vector<int16_t>> played;
};

/** Každý zvuk je krátký tón s jinou délkou (aby šly v testu rozlišit). */
class FakeSounds : public guineapig::SoundBank {
 public:
  FakeSounds() {
    for (std::size_t i = 0; i < guineapig::kLocalSounds.size(); ++i) {
      data_[i].assign((i + 1) * 20, 0x10);
    }
  }
  std::optional<guineapig::PcmView> sound(guineapig::LocalSound sound) override {
    auto& bytes = data_[static_cast<std::size_t>(sound)];
    return guineapig::PcmView{bytes.data(), bytes.size() / 2};
  }
  static std::size_t samplesOf(guineapig::LocalSound sound) {
    return (static_cast<std::size_t>(sound) + 1) * 10;
  }

 private:
  std::vector<uint8_t> data_[guineapig::kLocalSounds.size()];
};

/** Nastavení v paměti místo NVS. */
class MemorySettings : public guineapig::SettingsStore {
 public:
  std::optional<std::string> getString(std::string_view key) override {
    const auto it = values.find(std::string(key));
    if (it == values.end()) return std::nullopt;
    return it->second;
  }
  bool setString(std::string_view key, std::string_view value) override {
    values[std::string(key)] = std::string(value);
    return true;
  }
  bool erase(std::string_view key) override {
    values.erase(std::string(key));
    return true;
  }
  std::map<std::string, std::string> values;
};

inline std::string welcomeJson(int64_t pingIntervalMs = 15000, int64_t maxUtteranceMs = 15000) {
  return R"({"type":"welcome","protocol":1,"sessionId":"s1","mode":"mock","serverVersion":"test",)"
         R"("audio":{"format":"pcm_s16le","sampleRate":16000,"channels":1},)"
         R"("limits":{"helloTimeoutMs":5000,"maxUtteranceMs":)" +
         std::to_string(maxUtteranceMs) +
         R"(,"minUtteranceMs":300,"audioIdleTimeoutMs":5000,"processingTimeoutMs":20000,)"
         R"("maxResponseMs":30000,"pingIntervalMs":)" +
         std::to_string(pingIntervalMs) +
         R"(,"connectionTimeoutMs":45000,"maxExchangesPerMinute":10,"maxJsonBytes":8192,)"
         R"("maxBinaryBytes":16384}})";
}

}  // namespace test
