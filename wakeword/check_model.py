"""Rychlá kontrola modelu v repozitáři (běží v CI, bez sítě a bez mikrofonu).

Ověří manifesty, že modely jdou načíst přes pymicro-wakeword, a chování na krátkých
syntetických nahrávkách z `fixtures/` (hlas Piper jirka, CC0). Model „Ahoj morče“: spustí
ho „Ahoj morče“; „Ahoj mami“, „Ahoj“, ticho a šum ne. Záložní model „Ahoj“: spustí ho
„Ahoj“ i každá věta, která jím začíná; „Dobrý den“, ticho a šum ne. Není to měření
přesnosti, na to je `evaluate.py`.
"""

from __future__ import annotations

import json
import sys
import wave
from pathlib import Path

import numpy as np
from pymicro_wakeword import MicroWakeWord, MicroWakeWordFeatures

HERE = Path(__file__).parent
SAMPLE_RATE = 16000
# Manifest → (wake-up slovo, nahrávka → má spustit).
MODELS = {
    "models/ahoj_morce.json": (
        "Ahoj morče",
        {
            "ahoj_morce_piper_jirka.wav": True,
            "ahoj_mami_piper_jirka.wav": False,
            "ahoj_piper_jirka.wav": False,
            "dobry_den_piper_jirka.wav": False,
        },
    ),
    "models/ahoj.json": (
        "Ahoj",
        {
            "ahoj_piper_jirka.wav": True,
            "ahoj_morce_piper_jirka.wav": True,
            "ahoj_mami_piper_jirka.wav": True,
            "dobry_den_piper_jirka.wav": False,
        },
    ),
}


def check_manifest(path: Path, config: dict, wake_word: str) -> None:
    assert config["type"] == "micro" and config["version"] == 2, "manifest není microWakeWord v2"
    assert config["wake_word"] == wake_word
    assert (path.parent / config["model"]).is_file(), "chybí soubor modelu"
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
    failures = []
    for manifest, (wake_word, cases) in MODELS.items():
        path = HERE / manifest
        config = json.loads(path.read_text(encoding="utf-8"))
        check_manifest(path, config, wake_word)
        model = MicroWakeWord.from_config(path)
        rng = np.random.default_rng(1)
        for name, expected in cases.items():
            if detects(model, read_wav(HERE / "fixtures" / name)) != expected:
                failures.append(f"{wake_word}: {name}: čekáno {'spuštění' if expected else 'nic'}")
        if detects(model, np.zeros(SAMPLE_RATE * 5)):
            failures.append(f"{wake_word}: ticho spustilo detekci")
        if detects(model, rng.normal(0, 2000, SAMPLE_RATE * 5)):
            failures.append(f"{wake_word}: šum spustil detekci")
        micro = config["micro"]
        print(f"{wake_word}: práh {micro['probability_cutoff']}, okno {micro['sliding_window_size']}")
    if failures:
        print("\n".join(failures))
        sys.exit(1)
    print("OK")


if __name__ == "__main__":
    main()
