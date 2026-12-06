#include "guineapig/wav.hpp"

#include <cstring>

#include "guineapig/constants.hpp"

namespace guineapig {

namespace {
uint32_t readU32(const uint8_t* p) {
  return static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) |
         (static_cast<uint32_t>(p[2]) << 16) | (static_cast<uint32_t>(p[3]) << 24);
}

uint16_t readU16(const uint8_t* p) {
  return static_cast<uint16_t>(p[0] | (p[1] << 8));
}
}  // namespace

std::optional<PcmView> parseWav(const uint8_t* data, std::size_t size) {
  if (data == nullptr || size < 12 || std::memcmp(data, "RIFF", 4) != 0 ||
      std::memcmp(data + 8, "WAVE", 4) != 0) {
    return std::nullopt;
  }
  bool formatOk = false;
  std::size_t offset = 12;
  while (offset + 8 <= size) {
    const uint8_t* chunk = data + offset;
    const std::size_t chunkSize = readU32(chunk + 4);
    const std::size_t body = offset + 8;
    if (chunkSize > size - body) return std::nullopt;
    if (std::memcmp(chunk, "fmt ", 4) == 0) {
      if (chunkSize < 16) return std::nullopt;
      const uint8_t* fmt = data + body;
      const uint16_t audioFormat = readU16(fmt);  // 1 = PCM
      const uint16_t channels = readU16(fmt + 2);
      const uint32_t sampleRate = readU32(fmt + 4);
      const uint16_t bitsPerSample = readU16(fmt + 14);
      formatOk = audioFormat == 1 && channels == kAudioChannels &&
                 sampleRate == static_cast<uint32_t>(kAudioSampleRate) &&
                 bitsPerSample == kBytesPerSample * 8;
      if (!formatOk) return std::nullopt;
    } else if (std::memcmp(chunk, "data", 4) == 0) {
      if (!formatOk) return std::nullopt;  // „fmt “ musí být před daty
      return PcmView{data + body, chunkSize / kBytesPerSample};
    }
    offset = body + chunkSize + (chunkSize & 1);  // bloky jsou zarovnané na sudý bajt
  }
  return std::nullopt;
}

}  // namespace guineapig
