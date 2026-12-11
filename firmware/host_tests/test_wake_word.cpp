// Detektor wake-up slova nad syntetickými nahrávkami z wakeword/fixtures (Piper, CC0), stejné
// případy jako wakeword/check_model.py. Není to měření přesnosti ani důkaz funkce na desce.
#include <doctest/doctest.h>

#include <cstdint>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include "guineapig/embedded_wake_word.hpp"
#include "guineapig/wake_word.hpp"
#include "guineapig/wav.hpp"

using guineapig::WakeWordDetector;
using guineapig::WakeWordOptions;

namespace {

constexpr std::size_t kBlock = 320;  // 20 ms jako úloha mikrofonu na desce
/** Výchozí práh modelu „Ahoj“ na desce (Kconfig GUINEAPIG_WAKE_WORD_AHOJ_CUTOFF_PERMILLE). */
constexpr double kAhojCutoff = 0.80;
/** Okno modelu „Ahoj“ (manifest wakeword/models/ahoj.json). */
constexpr int kAhojWindow = 10;

std::vector<uint8_t> readFile(const std::string& path) {
  std::ifstream file(path, std::ios::binary);
  REQUIRE_MESSAGE(file.good(), path);
  return {std::istreambuf_iterator<char>(file), {}};
}

const std::vector<uint8_t>& model() {
  static const std::vector<uint8_t> data =
      readFile(std::string(GUINEAPIG_WAKEWORD_DIR) + "/models/ahoj_morce.tflite");
  return data;
}

/** Záložní model „Ahoj“. */
const std::vector<uint8_t>& ahojModel() {
  static const std::vector<uint8_t> data =
      readFile(std::string(GUINEAPIG_WAKEWORD_DIR) + "/models/ahoj.tflite");
  return data;
}

WakeWordOptions options(double cutoff = 0.97, const std::vector<uint8_t>& data = model(),
                        int window = 7) {
  WakeWordOptions result;
  result.slidingWindow = window;
  result.model = data.data();
  result.modelSize = data.size();
  result.cutoff = cutoff;
  return result;
}

/** 1 s ticha, nahrávka a 0,5 s ticha, jako check_model.py. */
std::vector<int16_t> padded(const std::string& path) {
  const std::vector<uint8_t> wav = readFile(path);
  const auto pcm = guineapig::parseWav(wav.data(), wav.size());
  REQUIRE(pcm.has_value());
  std::vector<int16_t> samples(16000, 0);
  for (std::size_t i = 0; i < pcm->samples; ++i) samples.push_back(pcm->sample(i));
  samples.insert(samples.end(), 8000, 0);
  return samples;
}

int detections(WakeWordDetector& detector, const std::vector<int16_t>& samples) {
  int count = 0;
  for (std::size_t i = 0; i + kBlock <= samples.size(); i += kBlock) {
    if (detector.process(samples.data() + i, kBlock)) ++count;
  }
  return count;
}

std::string fixture(const char* name) {
  return std::string(GUINEAPIG_WAKEWORD_DIR) + "/fixtures/" + name;
}

}  // namespace

TEST_CASE("wake word detector loads the model") {
  WakeWordDetector detector;
  CHECK_FALSE(detector.begin(WakeWordOptions{}));
  CHECK_FALSE(detector.process(nullptr, 0));
  REQUIRE(detector.begin(options()));
  CHECK(detector.arenaUsed() > 0);
  CHECK(detector.arenaUsed() < options().arenaSize);
}

TEST_CASE("wake word detector fires once on 'Ahoj morče'") {
  WakeWordDetector detector;
  REQUIRE(detector.begin(options()));
  CHECK(detections(detector, padded(fixture("ahoj_morce_piper_jirka.wav"))) == 1);
  CHECK(detector.takePeak() > 0.97);
  CHECK(detector.takePeak() == 0.0);
  // Po detekci a reset() funguje znovu.
  detector.reset();
  CHECK(detections(detector, padded(fixture("ahoj_morce_piper_jirka.wav"))) == 1);
}

TEST_CASE("wake word detector ignores other speech, silence and the pig's own sounds") {
  WakeWordDetector detector;
  REQUIRE(detector.begin(options(0.7)));
  CHECK(detections(detector, padded(fixture("ahoj_mami_piper_jirka.wav"))) == 0);
  CHECK(detections(detector, padded(fixture("ahoj_piper_jirka.wav"))) == 0);
  CHECK(detections(detector, std::vector<int16_t>(32000, 0)) == 0);
  for (const char* sound : {"squeak", "squeak_long", "purr", "listening"}) {
    CAPTURE(sound);
    detector.reset();
    CHECK(detections(detector,
                     padded(std::string(GUINEAPIG_SOUNDS_DIR) + "/" + sound + ".wav")) == 0);
  }
  CHECK(detector.takePeak() < 0.3);
}

TEST_CASE("backup model 'Ahoj' fires on every greeting that starts with it") {
  WakeWordDetector detector;
  REQUIRE(detector.begin(options(kAhojCutoff, ahojModel(), kAhojWindow)));
  CHECK(detector.arenaUsed() < options().arenaSize);
  for (const char* name :
       {"ahoj_piper_jirka.wav", "ahoj_morce_piper_jirka.wav", "ahoj_mami_piper_jirka.wav"}) {
    CAPTURE(name);
    detector.reset();
    CHECK(detections(detector, padded(fixture(name))) == 1);
  }
}

TEST_CASE("backup model 'Ahoj' ignores other speech, silence and the pig's own sounds") {
  WakeWordDetector detector;
  REQUIRE(detector.begin(options(kAhojCutoff, ahojModel(), kAhojWindow)));
  CHECK(detections(detector, padded(fixture("dobry_den_piper_jirka.wav"))) == 0);
  CHECK(detections(detector, std::vector<int16_t>(32000, 0)) == 0);
  for (const char* sound : {"squeak", "squeak_long", "purr", "listening"}) {
    CAPTURE(sound);
    detector.reset();
    CHECK(detections(detector,
                     padded(std::string(GUINEAPIG_SOUNDS_DIR) + "/" + sound + ".wav")) == 0);
  }
}

TEST_CASE("wake word model is chosen by its settings name") {
  using guineapig::WakeWordModel;
  CHECK(guineapig::wakeWordModelFromName("ahoj_morce") == WakeWordModel::ahoj_morce);
  CHECK(guineapig::wakeWordModelFromName("ahoj") == WakeWordModel::ahoj);
  CHECK_FALSE(guineapig::wakeWordModelFromName("Ahoj").has_value());
  CHECK_FALSE(guineapig::wakeWordModelFromName("").has_value());
  CHECK(guineapig::wakeWordModelName(WakeWordModel::ahoj) == "ahoj");
  CHECK(guineapig::wakeWordModelName(WakeWordModel::ahoj_morce) == "ahoj_morce");
}
