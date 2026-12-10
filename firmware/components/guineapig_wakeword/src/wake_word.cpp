#include "guineapig/wake_word.hpp"

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <vector>

#include "frontend.h"
#include "frontend_util.h"
#include "tensorflow/lite/micro/micro_allocator.h"
#include "tensorflow/lite/micro/micro_interpreter.h"
#include "tensorflow/lite/micro/micro_mutable_op_resolver.h"
#include "tensorflow/lite/micro/micro_resource_variable.h"
#include "tensorflow/lite/micro/schema/schema_generated.h"

namespace guineapig {

namespace {

constexpr int kSampleRate = 16000;
/** Počet pásem spektrogramu; vstup modelu je [1, kroky, 40]. */
constexpr int kFeatureSize = 40;
constexpr std::size_t kVariableArenaSize = 4096;
constexpr int kResourceVariables = 20;
/** Po startu a po reset() se prvních pár inferencí nepočítá (stav modelu se ustaluje). */
constexpr int kWarmupInferences = 20;

/** Nastavení příznaků, se kterým microWakeWord modely trénuje (ESPHome, pymicro-features). */
FrontendConfig frontendConfig() {
  FrontendConfig config = {};
  config.window.size_ms = 30;
  config.window.step_size_ms = 10;
  config.filterbank.num_channels = kFeatureSize;
  config.filterbank.lower_band_limit = 125.0F;
  config.filterbank.upper_band_limit = 7500.0F;
  config.noise_reduction.smoothing_bits = 10;
  config.noise_reduction.even_smoothing = 0.025F;
  config.noise_reduction.odd_smoothing = 0.06F;
  config.noise_reduction.min_signal_remaining = 0.05F;
  config.pcan_gain_control.enable_pcan = 1;
  config.pcan_gain_control.strength = 0.95F;
  config.pcan_gain_control.offset = 80.0F;
  config.pcan_gain_control.gain_bits = 21;
  config.log_scale.enable_log = 1;
  config.log_scale.scale_shift = 6;
  return config;
}

}  // namespace

struct WakeWordDetector::Impl {
  using Resolver = tflite::MicroMutableOpResolver<20>;

  FrontendState frontend = {};
  bool frontendReady = false;
  Resolver resolver;
  uint8_t* arena = nullptr;
  uint8_t* variableArena = nullptr;
  std::unique_ptr<tflite::MicroInterpreter> interpreter;
  std::vector<uint8_t> window;
  std::size_t windowIndex = 0;
  int stride = 0;
  int strideStep = 0;
  int warmup = kWarmupInferences;
  double cutoff = 0.97;
  double peak = 0;

  ~Impl() {
    interpreter.reset();
    if (frontendReady) FrontendFreeStateContents(&frontend);
    std::free(arena);
    std::free(variableArena);
  }

  bool registerOps() {
    return resolver.AddCallOnce() == kTfLiteOk && resolver.AddVarHandle() == kTfLiteOk &&
           resolver.AddReshape() == kTfLiteOk && resolver.AddReadVariable() == kTfLiteOk &&
           resolver.AddStridedSlice() == kTfLiteOk && resolver.AddConcatenation() == kTfLiteOk &&
           resolver.AddAssignVariable() == kTfLiteOk && resolver.AddConv2D() == kTfLiteOk &&
           resolver.AddMul() == kTfLiteOk && resolver.AddAdd() == kTfLiteOk &&
           resolver.AddMean() == kTfLiteOk && resolver.AddFullyConnected() == kTfLiteOk &&
           resolver.AddLogistic() == kTfLiteOk && resolver.AddQuantize() == kTfLiteOk &&
           resolver.AddDepthwiseConv2D() == kTfLiteOk &&
           resolver.AddAveragePool2D() == kTfLiteOk && resolver.AddMaxPool2D() == kTfLiteOk &&
           resolver.AddPad() == kTfLiteOk && resolver.AddPack() == kTfLiteOk &&
           resolver.AddSplitV() == kTfLiteOk;
  }

  /** Jeden řádek spektrogramu → vstup modelu; po `stride` řádcích inference. */
  bool pushFeatures(const FrontendOutput& output) {
    TfLiteTensor* input = interpreter->input(0);
    int8_t* data = tflite::GetTensorData<int8_t>(input) + kFeatureSize * strideStep;
    for (int i = 0; i < kFeatureSize; ++i) {
      // Stejné škálování jako ESPHome: výstup microfrontendu (0 až ~670) na int8.
      const int32_t scaled = (static_cast<int32_t>(output.values[i]) * 256 + 333) / 666 - 128;
      data[i] = static_cast<int8_t>(std::clamp<int32_t>(scaled, -128, 127));
    }
    if (++strideStep < stride) return false;
    strideStep = 0;
    if (interpreter->Invoke() != kTfLiteOk) return false;
    const uint8_t probability = interpreter->output(0)->data.uint8[0];
    if (warmup > 0) {
      --warmup;
      return false;
    }
    window[windowIndex] = probability;
    windowIndex = (windowIndex + 1) % window.size();
    uint32_t sum = 0;
    for (const uint8_t value : window) sum += value;
    const double mean = static_cast<double>(sum) / (255.0 * static_cast<double>(window.size()));
    peak = std::max(peak, mean);
    return mean > cutoff;
  }
};

WakeWordDetector::WakeWordDetector() = default;
WakeWordDetector::~WakeWordDetector() = default;

bool WakeWordDetector::begin(const WakeWordOptions& options) {
  impl_.reset();
  if (options.model == nullptr || options.modelSize == 0 || options.slidingWindow < 1) {
    return false;
  }
  auto impl = std::make_unique<Impl>();
  impl->cutoff = options.cutoff;
  impl->window.assign(static_cast<std::size_t>(options.slidingWindow), 0);

  const FrontendConfig config = frontendConfig();
  if (FrontendPopulateState(&config, &impl->frontend, kSampleRate) == 0) return false;
  impl->frontendReady = true;

  const tflite::Model* model = tflite::GetModel(options.model);
  if (model->version() != TFLITE_SCHEMA_VERSION || !impl->registerOps()) return false;

  // TFLM si začátek paměti zarovná sám.
  impl->arena = static_cast<uint8_t*>(std::malloc(options.arenaSize));
  impl->variableArena = static_cast<uint8_t*>(std::malloc(kVariableArenaSize));
  if (impl->arena == nullptr || impl->variableArena == nullptr) return false;
  tflite::MicroAllocator* allocator =
      tflite::MicroAllocator::Create(impl->variableArena, kVariableArenaSize);
  if (allocator == nullptr) return false;
  tflite::MicroResourceVariables* variables =
      tflite::MicroResourceVariables::Create(allocator, kResourceVariables);
  if (variables == nullptr) return false;
  impl->interpreter = std::make_unique<tflite::MicroInterpreter>(
      model, impl->resolver, impl->arena, options.arenaSize, variables);
  if (impl->interpreter->AllocateTensors() != kTfLiteOk) return false;

  const TfLiteTensor* input = impl->interpreter->input(0);
  const TfLiteTensor* output = impl->interpreter->output(0);
  if (input->type != kTfLiteInt8 || input->dims->size != 3 || input->dims->data[0] != 1 ||
      input->dims->data[2] != kFeatureSize || input->dims->data[1] < 1 ||
      output->type != kTfLiteUInt8) {
    return false;
  }
  impl->stride = input->dims->data[1];
  impl_ = std::move(impl);
  return true;
}

bool WakeWordDetector::process(const int16_t* samples, std::size_t count) {
  if (!impl_) return false;
  bool detected = false;
  while (count > 0) {
    std::size_t used = 0;
    const FrontendOutput output = FrontendProcessSamples(&impl_->frontend, samples, count, &used);
    samples += used;
    count -= used;
    if (output.size == static_cast<std::size_t>(kFeatureSize) && impl_->pushFeatures(output)) {
      detected = true;
    }
    if (used == 0) break;
  }
  if (detected) reset();
  return detected;
}

void WakeWordDetector::reset() {
  if (!impl_) return;
  FrontendReset(&impl_->frontend);
  std::fill(impl_->window.begin(), impl_->window.end(), static_cast<uint8_t>(0));
  impl_->windowIndex = 0;
  impl_->strideStep = 0;
  impl_->warmup = kWarmupInferences;
}

double WakeWordDetector::takePeak() {
  if (!impl_) return 0;
  const double peak = impl_->peak;
  impl_->peak = 0;
  return peak;
}

std::size_t WakeWordDetector::arenaUsed() const {
  return impl_ ? impl_->interpreter->arena_used_bytes() : 0;
}

}  // namespace guineapig
