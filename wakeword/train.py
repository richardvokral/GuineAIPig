"""Natrénuje model microWakeWord „Ahoj morče“ z příznaků z `prepare_features.py`.

Zapíše `training_parameters.yaml` do `--work` a spustí `microwakeword.model_train_eval`
(architektura mixednet a parametry podle notebooku microWakeWord). Výsledek:
`<work>/trained/tflite_stream_state_internal_quant/stream_state_internal_quant.tflite`.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

import yaml


def feature(path: Path, weight: float, truth: bool, strategy: str, penalty: float = 1.0) -> dict:
    return {
        "features_dir": str(path),
        "sampling_weight": weight,
        "penalty_weight": penalty,
        "truth": truth,
        "truncation_strategy": strategy,
        "type": "mmap",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--negatives", type=Path, required=True, help="Rozbalené kahrendt/microwakeword")
    parser.add_argument("--steps", type=int, nargs="+", default=[20000, 10000])
    parser.add_argument("--learning-rates", type=float, nargs="+", default=[0.001, 0.0002])
    parser.add_argument("--negative-weight", type=float, default=20.0)
    args = parser.parse_args()

    features = args.work / "features"
    n = len(args.steps)
    config = {
        "window_step_ms": 10,
        "train_dir": str(args.work / "trained"),
        "features": [
            feature(features / "positive", 2.0, True, "truncate_start"),
            feature(features / "adversarial", 3.0, False, "truncate_start"),
            feature(features / "czech_speech", 6.0, False, "random"),
            feature(args.negatives / "speech", 10.0, False, "random"),
            feature(args.negatives / "dinner_party", 10.0, False, "random"),
            feature(args.negatives / "no_speech", 5.0, False, "random"),
            # Jen validace a test (dlouhé nahrávky rozdělené po 100 ms).
            feature(args.negatives / "dinner_party_eval", 0.0, False, "split"),
            feature(features / "czech_speech_eval", 0.0, False, "split"),
        ],
        "training_steps": args.steps,
        "positive_class_weight": [1.0] * n,
        "negative_class_weight": [args.negative_weight] * n,
        "learning_rates": args.learning_rates,
        "batch_size": 128,
        "time_mask_max_size": [0],
        "time_mask_count": [0],
        "freq_mask_max_size": [0],
        "freq_mask_count": [0],
        "eval_step_interval": 500,
        "clip_duration_ms": 1500,
        "target_minimization": 0.9,
        "minimization_metric": None,
        "maximization_metric": "average_viable_recall",
    }
    config_path = args.work / "training_parameters.yaml"
    config_path.write_text(yaml.safe_dump(config, sort_keys=False), encoding="utf-8")

    command = [
        sys.executable, "-m", "microwakeword.model_train_eval",
        f"--training_config={config_path}",
        "--train", "1",
        "--restore_checkpoint", "1",
        "--test_tf_nonstreaming", "0",
        "--test_tflite_nonstreaming", "0",
        "--test_tflite_nonstreaming_quantized", "0",
        "--test_tflite_streaming", "0",
        "--test_tflite_streaming_quantized", "1",
        "--use_weights", "best_weights",
        "mixednet",
        "--pointwise_filters", "64,64,64,64",
        "--repeat_in_block", "1,1,1,1",
        "--mixconv_kernel_sizes", "[5],[7,11],[9,15],[23]",
        "--residual_connection", "0,0,0,0",
        "--first_conv_filters", "32",
        "--first_conv_kernel_size", "5",
        "--stride", "3",
    ]  # fmt: skip
    subprocess.run(command, check=True)


if __name__ == "__main__":
    main()
