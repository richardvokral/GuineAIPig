"""Vygeneruje syntetické vzorky pro trénink wake-up slova (16 kHz, mono, 16 bit WAV).
Slovo se volí přes `--word` (ahoj_morce nebo ahoj), každé slovo má vlastní `--out`.

Zdroje: české hlasy Piper (lokálně, zdarma) a OpenAI gpt-4o-mini-tts (placené, klíč
v proměnné OPENAI_API_KEY). Výstup patří mimo repozitář; skript je idempotentní
(existující soubory přeskočí), takže ho jde spustit znovu po přerušení.

Struktura výstupu:
  <out>/positive/train/*.wav       wake-up slovo (Piper + tréninkové hlasy OpenAI)
  <out>/positive/test/*.wav        wake-up slovo jen od hlasů OpenAI vyhrazených pro test
  <out>/adversarial/train/*.wav    podobné věty, které spustit nesmí
  <out>/adversarial/test/*.wav
"""

from __future__ import annotations

import argparse
import json
import os
import random
import time
import urllib.error
import urllib.request
import wave
from concurrent.futures import ThreadPoolExecutor
from math import gcd
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly

from phrases import OPENAI_INSTRUCTIONS, OPENAI_TEST_VOICES, OPENAI_TRAIN_VOICES, WORDS

SAMPLE_RATE = 16000
OPENAI_SAMPLE_RATE = 24000
OPENAI_MODEL = "gpt-4o-mini-tts"


def to_16k(samples: np.ndarray, rate: int) -> np.ndarray:
    if rate == SAMPLE_RATE:
        return samples.astype(np.float32)
    g = gcd(rate, SAMPLE_RATE)
    return resample_poly(samples.astype(np.float32), SAMPLE_RATE // g, rate // g)


def trim(samples: np.ndarray, pad_ms: int = 60) -> np.ndarray:
    """Ořízne ticho na začátku a konci (wake-up slovo má v tréninku končit u konce klipu)."""
    if samples.size == 0:
        return samples
    frame = SAMPLE_RATE // 100
    n = samples.size // frame
    if n == 0:
        return samples
    rms = np.sqrt(np.mean(samples[: n * frame].reshape(n, frame) ** 2, axis=1))
    loud = np.nonzero(rms > max(rms.max() * 0.05, 30.0))[0]
    if loud.size == 0:
        return samples
    pad = pad_ms * SAMPLE_RATE // 1000
    start = max(0, loud[0] * frame - pad)
    end = min(samples.size, (loud[-1] + 1) * frame + pad)
    return samples[start:end]


def write_wav(path: Path, samples: np.ndarray) -> None:
    data = np.clip(np.round(samples), -32768, 32767).astype("<i2")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with wave.open(str(tmp), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(SAMPLE_RATE)
        wav.writeframes(data.tobytes())
    tmp.replace(path)


# ---------- Piper ----------


def piper_samples(voices_dir: Path, out: Path, count: int, texts: list[str], seed: int) -> int:
    from piper_tts import PiperVoice, SynthesisConfig

    rng = random.Random(seed)
    made = 0
    for model in sorted(voices_dir.glob("*.onnx")):
        voice = PiperVoice.load(str(model))
        name = model.stem.replace("cs_CZ-", "")
        for i in range(count):
            path = out / f"piper_{name}_{i:04d}.wav"
            config = SynthesisConfig(
                length_scale=rng.uniform(0.75, 1.35),
                noise_scale=rng.uniform(0.3, 1.0),
                noise_w_scale=rng.uniform(0.3, 1.2),
            )
            text = rng.choice(texts)
            if path.exists():
                continue
            chunks = list(voice.synthesize(text, syn_config=config))
            audio = np.concatenate([c.audio_int16_array for c in chunks]).astype(np.float32)
            write_wav(path, trim(to_16k(audio, chunks[0].sample_rate)))
            made += 1
    return made


# ---------- OpenAI ----------


def openai_speech(voice: str, text: str, instructions: str) -> np.ndarray:
    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        raise SystemExit("OPENAI_API_KEY is not set")
    body = json.dumps(
        {
            "model": OPENAI_MODEL,
            "voice": voice,
            "input": text,
            "instructions": instructions,
            "response_format": "pcm",
        }
    ).encode()
    for attempt in range(5):
        request = urllib.request.Request(
            "https://api.openai.com/v1/audio/speech",
            data=body,
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                pcm = response.read()
            return np.frombuffer(pcm[: len(pcm) // 2 * 2], dtype="<i2").astype(np.float32)
        except urllib.error.HTTPError as error:
            if error.code not in (429, 500, 502, 503, 504) or attempt == 4:
                raise
        except urllib.error.URLError:
            if attempt == 4:
                raise
        time.sleep(2**attempt)
    raise RuntimeError("unreachable")


def openai_jobs(out: Path, voices: list[str], texts: list[str], per_voice: int, seed: int):
    rng = random.Random(seed)
    jobs = []
    for voice in voices:
        for i in range(per_voice):
            text = texts[i % len(texts)] if per_voice >= len(texts) else rng.choice(texts)
            instructions = OPENAI_INSTRUCTIONS[(i + rng.randrange(1000)) % len(OPENAI_INSTRUCTIONS)]
            jobs.append((out / f"openai_{voice}_{i:04d}.wav", voice, text, instructions))
    return jobs


def run_openai(jobs, workers: int) -> int:
    todo = [job for job in jobs if not job[0].exists()]

    def work(job) -> None:
        path, voice, text, instructions = job
        audio = openai_speech(voice, text, instructions)
        write_wav(path, trim(to_16k(audio, OPENAI_SAMPLE_RATE)))
        path.with_suffix(".txt").write_text(f"{text}\n{instructions}\n", encoding="utf-8")

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(work, todo))
    return len(todo)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--piper-voices", type=Path, help="Adresář s českými hlasy Piper (.onnx)")
    parser.add_argument("--piper-count", type=int, default=600, help="Pozitivních vzorků na hlas")
    parser.add_argument("--piper-adversarial", type=int, default=300, help="Negativních na hlas")
    parser.add_argument("--openai", action="store_true", help="Generovat i hlasy OpenAI (placené)")
    parser.add_argument("--openai-per-voice", type=int, default=36)
    parser.add_argument("--openai-test-per-voice", type=int, default=24)
    parser.add_argument("--openai-adversarial-per-voice", type=int, default=30)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--word", choices=sorted(WORDS), default="ahoj_morce", help="Sada vět z phrases.py")
    args = parser.parse_args()
    POSITIVE_TEXTS, ADVERSARIAL_TEXTS = WORDS[args.word]

    if args.piper_voices:
        made = piper_samples(
            args.piper_voices, args.out / "positive/train", args.piper_count, POSITIVE_TEXTS, args.seed
        )
        made += piper_samples(
            args.piper_voices,
            args.out / "adversarial/train",
            args.piper_adversarial,
            ADVERSARIAL_TEXTS,
            args.seed + 1,
        )
        print(f"piper: {made} new samples")

    if args.openai:
        jobs = openai_jobs(
            args.out / "positive/train", OPENAI_TRAIN_VOICES, POSITIVE_TEXTS, args.openai_per_voice, args.seed
        )
        jobs += openai_jobs(
            args.out / "positive/test",
            OPENAI_TEST_VOICES,
            POSITIVE_TEXTS,
            args.openai_test_per_voice,
            args.seed + 2,
        )
        jobs += openai_jobs(
            args.out / "adversarial/train",
            OPENAI_TRAIN_VOICES,
            ADVERSARIAL_TEXTS,
            args.openai_adversarial_per_voice,
            args.seed + 3,
        )
        jobs += openai_jobs(
            args.out / "adversarial/test",
            OPENAI_TEST_VOICES,
            ADVERSARIAL_TEXTS,
            len(ADVERSARIAL_TEXTS),
            args.seed + 4,
        )
        print(f"openai: {len(jobs)} samples planned")
        print(f"openai: {run_openai(jobs, args.workers)} new samples")


if __name__ == "__main__":
    main()
