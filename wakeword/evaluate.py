"""Změří natrénovaný model „Ahoj morče“ stejným během, jaký používá listen.py (pymicro-wakeword).

Měří se jen na datech, která model při tréninku neviděl:
  - pozitivní vzorky od vyhrazených hlasů OpenAI (falešná odmítnutí, čistě i se šumem),
  - podobné věty od stejných hlasů (falešná spuštění na „Ahoj mami“ apod.),
  - souvislá česká řeč FLEURS test (falešná spuštění za hodinu).

Výsledek je tabulka pro různé prahy (probability_cutoff) a délky okna (sliding_window_size)
a doporučené nastavení. Všechno je syntetické: skutečné dětské hlasy ani mikrofon Atomu
tím ověřené nejsou.
"""

from __future__ import annotations

import argparse
import json
import random
import wave
from pathlib import Path

import numpy as np
from pymicro_wakeword import MicroWakeWord, MicroWakeWordFeatures

SAMPLE_RATE = 16000
CUTOFFS = [round(0.5 + 0.01 * i, 2) for i in range(50)]
# Okno 1 (jediná špička spustí) se nedoporučuje; ESPHome používá typicky 5.
WINDOWS = [3, 5, 7, 10]
# Po spuštění se další detekce ignorují (jako microWakeWord: 75 inferencí po 30 ms ≈ 2,25 s).
COOLDOWN = 75
# Cíl: nejvýš 0,5 falešného spuštění za hodinu souvislé řeči.
MAX_FAPH = 0.5


def read_wav(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as wav:
        if wav.getframerate() != SAMPLE_RATE or wav.getsampwidth() != 2 or wav.getnchannels() != 1:
            raise ValueError(f"{path}: potřeba 16 kHz, 16 bit, mono")
        return np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32)


def load_model(config: Path) -> MicroWakeWord:
    model = MicroWakeWord.from_config(config)
    # Surové pravděpodobnosti každé inference; okno se počítá až tady, pro všechna nastavení najednou.
    model.sliding_window_size = 1
    model._probabilities = type(model._probabilities)(maxlen=1)  # noqa: SLF001
    return model


def probabilities(model: MicroWakeWord, audio: np.ndarray) -> np.ndarray:
    """Pravděpodobnost z každé inference (jednou za `stride` × 10 ms)."""
    model.reset()
    features = MicroWakeWordFeatures()
    pcm = np.clip(np.round(audio), -32768, 32767).astype("<i2").tobytes()
    out: list[float] = []
    for chunk in features.process_streaming(pcm):
        model.process_streaming_prob(chunk)
        if not model._features:  # noqa: SLF001 — inference proběhla, buffer se vyprázdnil
            out.append(model._probabilities[-1])  # noqa: SLF001
    return np.asarray(out, dtype=np.float32)


def window_means(probs: np.ndarray, window: int) -> np.ndarray:
    if probs.size < window:
        return np.zeros(0, dtype=np.float32)
    kernel = np.ones(window, dtype=np.float32) / window
    return np.convolve(probs, kernel, mode="valid")


def detected(probs: np.ndarray) -> np.ndarray:
    """Pro každé (okno, práh) jestli klip spustil detekci. Tvar [okna, prahy]."""
    result = np.zeros((len(WINDOWS), len(CUTOFFS)), dtype=bool)
    cutoffs = np.asarray(CUTOFFS)
    for i, window in enumerate(WINDOWS):
        means = window_means(probs, window)
        if means.size:
            result[i] = means.max() > cutoffs
    return result


def count_accepts(probs: np.ndarray) -> np.ndarray:
    """Počet spuštění v dlouhém záznamu s ochrannou dobou po každém spuštění. Tvar [okna, prahy]."""
    result = np.zeros((len(WINDOWS), len(CUTOFFS)), dtype=int)
    for i, window in enumerate(WINDOWS):
        means = window_means(probs, window)
        for j, cutoff in enumerate(CUTOFFS):
            above = np.nonzero(means > cutoff)[0]
            last = -COOLDOWN - 1
            for index in above:
                if index - last > COOLDOWN:
                    result[i, j] += 1
                    last = index
    return result


def pad(audio: np.ndarray, rng: random.Random) -> np.ndarray:
    """Klip uprostřed: 1–2 s předtím (model se „zahřeje“), 0,5 s potom, slabý šum místo digitálního ticha."""
    before = int(SAMPLE_RATE * rng.uniform(1.0, 2.0))
    after = SAMPLE_RATE // 2
    noise = np.random.default_rng(rng.randrange(1 << 30)).normal(0, 8, before + audio.size + after)
    noise[before : before + audio.size] += audio
    return noise.astype(np.float32)


def mix_noise(audio: np.ndarray, noise_files: list[Path], snr_db: float, rng: random.Random) -> np.ndarray:
    noise = read_wav(rng.choice(noise_files))
    while noise.size < audio.size:
        noise = np.concatenate([noise, noise])
    start = rng.randrange(noise.size - audio.size + 1)
    noise = noise[start : start + audio.size]
    speech_power = np.mean(audio**2) + 1e-9
    noise_power = np.mean(noise**2) + 1e-9
    return audio + noise * np.sqrt(speech_power / (noise_power * 10 ** (snr_db / 10)))


def labelled(model: MicroWakeWord, files: list[Path], noise: list[Path] | None, snr_db: float, seed: int):
    rng = random.Random(seed)
    hits = np.zeros((len(WINDOWS), len(CUTOFFS)), dtype=int)
    for path in files:
        audio = pad(read_wav(path), rng)
        if noise:
            audio = mix_noise(audio, noise, snr_db, rng)
        hits += detected(probabilities(model, audio))
    return hits / max(len(files), 1)


def ambient(model: MicroWakeWord, files: list[Path]) -> tuple[np.ndarray, float]:
    """Souvislá řeč: soubory za sebou v jednom proudu, bez resetu mezi nimi."""
    model.reset()
    features = MicroWakeWordFeatures()
    probs: list[float] = []
    seconds = 0.0
    for path in files:
        audio = read_wav(path)
        seconds += audio.size / SAMPLE_RATE
        for chunk in features.process_streaming(audio.astype("<i2").tobytes()):
            model.process_streaming_prob(chunk)
            if not model._features:  # noqa: SLF001
                probs.append(model._probabilities[-1])  # noqa: SLF001
    return count_accepts(np.asarray(probs, dtype=np.float32)), seconds / 3600


def recommend(frr: np.ndarray, adversarial: np.ndarray, faph: np.ndarray) -> tuple[int, int]:
    """Při FA/h ≤ MAX_FAPH nejméně falešných odmítnutí, pak nejméně FA/h, pak podobných vět,
    pak menší okno (rychlejší reakce). Ze stejně dobrých prahů prostřední: rezerva oběma směry,
    protože skutečné hlasy dají jiné pravděpodobnosti než syntetické."""
    scores = {}
    for i in range(len(WINDOWS)):
        for j in range(len(CUTOFFS)):
            if faph[i, j] <= MAX_FAPH:
                scores[(i, j)] = (round(float(frr[i, j]), 6), round(float(faph[i, j]), 6), round(float(adversarial[i, j]), 6), i)
    if not scores:
        return WINDOWS.index(5), len(CUTOFFS) - 1
    best = min(scores.values())
    ties = sorted(j for (i, j), score in scores.items() if score == best)
    return best[3], ties[len(ties) // 2]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--config", type=Path, required=True, help="Manifest modelu (models/ahoj_morce.json)")
    parser.add_argument("--samples", type=Path, required=True, help="Výstup generate_samples.py")
    parser.add_argument("--ambient", type=Path, required=True, help="WAV se souvislou řečí (FLEURS test)")
    parser.add_argument("--noise", type=Path, help="WAV s hlukem na test se šumem (AudioSet)")
    parser.add_argument("--snr", type=float, default=5.0, help="Odstup řeči od šumu v dB")
    parser.add_argument("--out", type=Path, help="Uložit výsledky jako JSON")
    args = parser.parse_args()

    model = load_model(args.config)
    positive = sorted((args.samples / "positive/test").glob("*.wav"))
    negative = sorted((args.samples / "adversarial/test").glob("*.wav"))
    noise = sorted(args.noise.glob("*.wav")) if args.noise else None

    recall_clean = labelled(model, positive, None, 0, seed=1)
    recall_noisy = labelled(model, positive, noise, args.snr, seed=2) if noise else None
    adversarial = labelled(model, negative, None, 0, seed=3)
    accepts, hours = ambient(model, sorted(args.ambient.glob("*.wav")))
    faph = accepts / hours

    frr = 1 - recall_clean
    # Falešná odmítnutí čistě i se šumem dohromady.
    i, j = recommend(frr + (1 - recall_noisy if noise else 0), adversarial, faph)
    summary = {
        "positive_test_clips": len(positive),
        "adversarial_test_clips": len(negative),
        "ambient_hours": round(hours, 3),
        "snr_db": args.snr if noise else None,
        "recommended": {
            "sliding_window_size": WINDOWS[i],
            "probability_cutoff": CUTOFFS[j],
            "false_reject_clean": round(float(frr[i, j]), 4),
            "false_reject_noisy": round(float(1 - recall_noisy[i, j]), 4) if noise else None,
            "adversarial_false_accept": round(float(adversarial[i, j]), 4),
            "false_accepts_per_hour": round(float(faph[i, j]), 3),
        },
        "table": [
            {
                "sliding_window_size": WINDOWS[a],
                "probability_cutoff": CUTOFFS[b],
                "false_reject_clean": round(float(frr[a, b]), 4),
                "false_reject_noisy": round(float(1 - recall_noisy[a, b]), 4) if noise else None,
                "adversarial_false_accept": round(float(adversarial[a, b]), 4),
                "false_accepts_per_hour": round(float(faph[a, b]), 3),
            }
            for a in range(len(WINDOWS))
            for b in range(len(CUTOFFS))
        ],
    }

    print(f"pozitivní test: {len(positive)} klipů, podobné věty: {len(negative)}, řeč: {hours:.2f} h")
    print("okno  práh  odmítnuto  odmítnuto(šum)  podobné  FA/h")
    for row in summary["table"][::5]:
        noisy = row["false_reject_noisy"]
        print(
            f"{row['sliding_window_size']:>4}  {row['probability_cutoff']:.2f}  "
            f"{row['false_reject_clean']:>9.1%}  {'' if noisy is None else f'{noisy:.1%}':>14}  "
            f"{row['adversarial_false_accept']:>7.1%}  {row['false_accepts_per_hour']:>5.2f}"
        )
    print("doporučeno:", json.dumps(summary["recommended"], ensure_ascii=False))
    if args.out:
        args.out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
