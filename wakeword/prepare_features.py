"""Připraví zvuková data a spektrogramy (mmap) pro trénink microWakeWord.

Navazuje na `generate_samples.py` a stažená data (README.md v tomto adresáři). Všechno se
ukládá do `--work`, mimo repozitář. Postup podle `notebooks/basic_training_notebook.ipynb`
z microWakeWord, navíc čeština (FLEURS) a vyhrazené testovací hlasy.
"""

from __future__ import annotations

import argparse
import io
import json
import shutil
import urllib.request
import wave
from math import gcd
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

SAMPLE_RATE = 16000
HF = "https://huggingface.co"
RIR_DATASET = "davidscripka/MIT_environmental_impulse_responses"


def to_mono_16k(data: np.ndarray, rate: int) -> np.ndarray:
    if data.ndim > 1:
        data = data.mean(axis=1)
    if rate != SAMPLE_RATE:
        g = gcd(rate, SAMPLE_RATE)
        data = resample_poly(data, SAMPLE_RATE // g, rate // g)
    return data


def write_wav(path: Path, data: np.ndarray) -> None:
    pcm = np.clip(np.round(data * 32767), -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(SAMPLE_RATE)
        wav.writeframes(pcm.tobytes())


def fetch_rirs(dst: Path) -> None:
    if dst.exists() and any(dst.glob("*.wav")):
        return
    dst.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(f"{HF}/api/datasets/{RIR_DATASET}/tree/main/16khz") as r:
        files = [f["path"] for f in json.load(r) if f["path"].endswith(".wav")]
    for path in files:
        urllib.request.urlretrieve(f"{HF}/datasets/{RIR_DATASET}/resolve/main/{path}", dst / Path(path).name)
    print(f"rirs: {len(files)}")


def convert_dir(src: Path, pattern: str, dst: Path, max_seconds: float | None = None) -> None:
    if dst.exists() and any(dst.glob("*.wav")):
        return
    dst.mkdir(parents=True, exist_ok=True)
    count = 0
    for path in sorted(src.rglob(pattern)):
        try:
            data, rate = sf.read(str(path), dtype="float32", always_2d=False)
        except Exception as error:  # poškozený nebo nepodporovaný soubor přeskočit
            print(f"skip {path.name}: {error}")
            continue
        data = to_mono_16k(data, rate)
        if max_seconds:
            data = data[: int(max_seconds * SAMPLE_RATE)]
        write_wav(dst / f"{path.stem}.wav", data)
        count += 1
    print(f"{dst.name}: {count}")


def convert_audioset(parquet: Path, dst: Path) -> None:
    import pyarrow.parquet as pq

    if dst.exists() and any(dst.glob("*.wav")):
        return
    dst.mkdir(parents=True, exist_ok=True)
    table = pq.read_table(str(parquet))
    column = next(name for name in table.column_names if name in ("audio", "flac"))
    count = 0
    for i, cell in enumerate(table.column(column).to_pylist()):
        raw = cell["bytes"] if isinstance(cell, dict) else cell
        try:
            data, rate = sf.read(io.BytesIO(raw), dtype="float32", always_2d=False)
        except Exception:
            continue
        write_wav(dst / f"audioset_{i:05d}.wav", to_mono_16k(data, rate))
        count += 1
    print(f"audioset: {count}")


def features(work: Path, samples: Path) -> None:
    from mmap_ninja.ragged import RaggedMmap
    from microwakeword.audio.augmentation import Augmentation
    from microwakeword.audio.clips import Clips
    from microwakeword.audio.spectrograms import SpectrogramGeneration

    augmenter = Augmentation(
        augmentation_duration_s=3.2,
        augmentation_probabilities={
            "SevenBandParametricEQ": 0.1,
            "TanhDistortion": 0.1,
            "PitchShift": 0.15,
            "BandStopFilter": 0.1,
            "AddColorNoise": 0.1,
            "AddBackgroundNoise": 0.75,
            "Gain": 1.0,
            "RIR": 0.5,
        },
        impulse_paths=[str(work / "audio/rirs")],
        background_paths=[str(work / "audio/fma_16k"), str(work / "audio/audioset_16k")],
        background_min_snr_db=-5,
        background_max_snr_db=10,
        min_jitter_s=0.195,
        max_jitter_s=0.205,
    )

    def save(out: Path, generator) -> None:
        if out.exists():
            print(f"exists: {out}")
            return
        out.parent.mkdir(parents=True, exist_ok=True)
        RaggedMmap.from_generator(out_dir=str(out), sample_generator=generator, batch_size=100, verbose=True)

    def labelled(name: str, src: Path, test_src: Path | None) -> None:
        clips = Clips(input_directory=str(src), file_pattern="*.wav", random_split_seed=10, split_count=0.1)
        root = work / "features" / name
        train = SpectrogramGeneration(clips=clips, augmenter=augmenter, slide_frames=10, step_ms=10)
        save(root / "training/clips_mmap", train.spectrogram_generator(split="train", repeat=2))
        save(root / "validation/clips_mmap", train.spectrogram_generator(split="validation", repeat=1))
        if test_src is not None:
            # Test jen z hlasů, které v tréninku nejsou (OPENAI_TEST_VOICES).
            test_clips = Clips(input_directory=str(test_src), file_pattern="*.wav")
            test = SpectrogramGeneration(clips=test_clips, augmenter=augmenter, slide_frames=1, step_ms=10)
            save(root / "testing/clips_mmap", test.spectrogram_generator(repeat=1))

    labelled("positive", samples / "positive/train", samples / "positive/test")
    labelled("adversarial", samples / "adversarial/train", samples / "adversarial/test")

    # Česká řeč (FLEURS) jako negativa: dev na trénink, test na odhad falešných spuštění.
    cz_root = work / "features/czech_speech"
    dev = Clips(input_directory=str(work / "audio/fleurs_dev"), file_pattern="*.wav")
    save(
        cz_root / "training/speech_mmap",
        SpectrogramGeneration(clips=dev, step_ms=10, split_spectrogram_duration_s=3.0).spectrogram_generator(),
    )
    test = Clips(input_directory=str(work / "audio/fleurs_test"), file_pattern="*.wav")
    save(
        work / "features/czech_speech_eval/testing_ambient/speech_mmap",
        SpectrogramGeneration(clips=test, step_ms=10).spectrogram_generator(),
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True, help="Pracovní adresář (data, příznaky)")
    parser.add_argument("--samples", type=Path, required=True, help="Výstup generate_samples.py")
    args = parser.parse_args()
    raw = args.work / "data/raw"
    audio = args.work / "audio"

    fetch_rirs(audio / "rirs")
    convert_dir(raw / "fma", "*.mp3", audio / "fma_16k", max_seconds=30)
    convert_audioset(raw / "audioset_00.parquet", audio / "audioset_16k")
    convert_dir(raw / "fleurs/dev", "*.wav", audio / "fleurs_dev")
    convert_dir(raw / "fleurs/test", "*.wav", audio / "fleurs_test")
    features(args.work, args.samples)
    shutil.rmtree(args.work / "tmp", ignore_errors=True)


if __name__ == "__main__":
    main()
