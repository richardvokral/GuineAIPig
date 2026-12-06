"""Rychlá kontrola modelu v repozitáři (běží v CI, bez sítě a bez mikrofonu).

Ověří manifest, že model jde načíst přes pymicro-wakeword, a chování na krátkých
syntetických nahrávkách z `fixtures/` (hlas Piper jirka, CC0): „Ahoj morče“ spustí,
„Ahoj mami“, ticho a šum ne. Není to měření přesnosti, na to je `evaluate.py`.
"""

from __future__ import annotations

import json
import sys
import wave
from pathlib import Path

import numpy as np
from pymicro_wakeword import MicroWakeWord, MicroWakeWordFeatures

HERE = Path(__file__).parent
CONFIG = HERE / "models/ahoj_morce.json"
SAMPLE_RATE = 16000


def check_manifest(config: dict) -> None:
    assert config["type"] == "micro" and config["version"] == 2, "manifest není microWakeWord v2"
    assert config["wake_word"] == "Ahoj morče"
    assert (CONFIG.parent / config["model"]).is_file(), "chybí soubor modelu"
    micro = config["micro"]
    assert 0.5 <= micro["probability_cutoff"] < 1.0
    assert micro["feature_step_size"] == 10
    assert 1 <= micro["sliding_window_size"] <= 20
    assert micro["tensor_arena_size"] > 0


def detects(model: MicroWakeWord, audio: np.ndarray) -> bool:
    model.reset()
    features = MicroWakeWordFeatures()
    # 1 s ticha předem, aby se stav modelu ustálil, a 0,5 s potom.
    padded = np.concatenate([np.zeros(SAMPLE_RATE), audio, np.zeros(SAMPLE_RATE // 2)])
    pcm = np.clip(np.round(padded), -32768, 32767).astype("<i2").tobytes()
    return any(model.process_streaming(chunk) for chunk in features.process_streaming(pcm))


def read_wav(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as wav:
        assert wav.getframerate() == SAMPLE_RATE and wav.getsampwidth() == 2 and wav.getnchannels() == 1
        return np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32)


def main() -> None:
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    check_manifest(config)
    model = MicroWakeWord.from_config(CONFIG)
    rng = np.random.default_rng(1)
    cases = {
        "ahoj_morce_piper_jirka.wav": True,
        "ahoj_mami_piper_jirka.wav": False,
    }
    failures = []
    for name, expected in cases.items():
        if detects(model, read_wav(HERE / "fixtures" / name)) != expected:
            failures.append(f"{name}: čekáno {'spuštění' if expected else 'nic'}")
    if detects(model, np.zeros(SAMPLE_RATE * 5)):
        failures.append("ticho spustilo detekci")
    if detects(model, rng.normal(0, 2000, SAMPLE_RATE * 5)):
        failures.append("šum spustil detekci")
    if failures:
        print("\n".join(failures))
        sys.exit(1)
    print(f"OK: {config['wake_word']}, práh {config['micro']['probability_cutoff']}, okno {config['micro']['sliding_window_size']}")


if __name__ == "__main__":
    main()
