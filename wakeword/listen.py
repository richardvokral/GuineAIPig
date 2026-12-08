"""Poslouchá mikrofon počítače a hlásí, když zazní „Ahoj morče“.

Test modelu na PC (Windows, macOS, Linux) dřív, než se dostane do Atomu. Běží stejný model
i stejný výpočet příznaků jako na zařízení (microWakeWord přes pymicro-wakeword), ale mikrofon,
zesílení a hluk se od Atomu liší: úspěch tady není důkaz, že model funguje na zařízení.

  python listen.py                     výchozí model a mikrofon
  python listen.py --quiet             jen detekce, bez průběžné hlasitosti
  python listen.py --test-mic          najde mikrofon, který slyší (mluv při testu)
  python listen.py --list-devices      seznam mikrofonů
  python listen.py --device 5 --cutoff 0.9
"""

from __future__ import annotations

import argparse
import queue
import sys
import time
from pathlib import Path

import numpy as np
import sounddevice as sd
from pymicro_wakeword import MicroWakeWord, MicroWakeWordFeatures

SAMPLE_RATE = 16000
BLOCK = 1600  # 100 ms
DEFAULT_CONFIG = Path(__file__).parent / "models/ahoj_morce.json"


def level_of(pcm: np.ndarray) -> float:
    """Hlasitost (RMS) 0–1 pro 16bitové vzorky."""
    return float(np.sqrt(np.mean(pcm.astype(np.float32) ** 2)) / 32768) if pcm.size else 0.0


def level_bar(level: float, width: int = 20) -> str:
    """Logaritmický ukazatel od −70 dB (ticho) do −10 dB (hlasitá řeč), aby byl vidět i tichý mikrofon."""
    if level <= 0:
        return " " * width
    filled = int((20 * np.log10(level) + 70) / 60 * width)
    return ("#" * max(0, min(width, filled))).ljust(width)


class Resampler:
    """Převzorkování po blocích na 16 kHz: dolní propust (okénkovaný sinc) a lineární interpolace."""

    def __init__(self, rate: int) -> None:
        self.step = rate / SAMPLE_RATE
        cutoff = 7600 / rate
        taps = np.arange(63) - 31
        kernel = 2 * cutoff * np.sinc(2 * cutoff * taps) * np.hamming(63)
        self.kernel = (kernel / kernel.sum()).astype(np.float32)
        self.history = np.zeros(62, dtype=np.float32)
        self.tail = np.zeros(0, dtype=np.float32)
        self.pos = 0.0

    def process(self, samples: np.ndarray) -> np.ndarray:
        buffer = np.concatenate([self.history, samples.astype(np.float32)])
        self.history = buffer[-62:]
        filtered = np.concatenate([self.tail, np.convolve(buffer, self.kernel, mode="valid")])
        last = filtered.size - 1
        count = int((last - self.pos) // self.step) + 1 if last >= self.pos else 0
        positions = self.pos + self.step * np.arange(count)
        out = np.interp(positions, np.arange(filtered.size), filtered)
        following = self.pos + self.step * count
        drop = min(int(following), filtered.size)
        self.tail = filtered[drop:]
        self.pos = following - drop
        return out


class Microphone:
    """Vstup jako 16 kHz mono int16 po 100 ms. Zařízení, které 16 kHz neumí, se převzorkuje."""

    def __init__(self, device, on_block) -> None:
        info = sd.query_devices(device, "input")
        api = sd.query_hostapis(info["hostapi"])["name"]
        self.name = f"{info['name']} ({api})"
        # WASAPI ve sdíleném režimu umí převod formátu sám, jen se o něj musí požádat.
        extra = sd.WasapiSettings(auto_convert=True) if "WASAPI" in api else None
        self.resampler: Resampler | None = None

        def callback(indata, _frames, _time, status) -> None:
            if status:
                print(status, file=sys.stderr)
            mono = indata.mean(axis=1) if indata.shape[1] > 1 else indata[:, 0]
            if self.resampler is not None:
                mono = self.resampler.process(mono)
            on_block(np.clip(np.round(mono * 32767), -32768, 32767).astype("<i2").tobytes())

        try:
            self.stream = sd.InputStream(
                samplerate=SAMPLE_RATE, blocksize=BLOCK, dtype="float32", channels=1,
                device=device, callback=callback, extra_settings=extra,
            )  # fmt: skip
        except sd.PortAudioError:
            rate = int(info["default_samplerate"])
            self.resampler = Resampler(rate)
            self.name += f", převzorkováno z {rate} Hz"
            self.stream = sd.InputStream(
                samplerate=rate, blocksize=rate // 10, dtype="float32",
                channels=min(int(info["max_input_channels"]), 2),
                device=device, callback=callback, extra_settings=extra,
            )  # fmt: skip


def test_microphones() -> None:
    """Nahraje 1,5 s z každého vstupu přes všechna zvuková rozhraní a ukáže hlasitost."""
    print("Mluv nahlas (třeba počítej), dokud test neskončí.\n")
    found = False
    for index, info in enumerate(sd.query_devices()):
        if info["max_input_channels"] < 1:
            continue
        found = True
        api = sd.query_hostapis(info["hostapi"])["name"]
        blocks: list[bytes] = []
        try:
            mic = Microphone(index, blocks.append)
            with mic.stream:
                time.sleep(1.5)
            level = level_of(np.frombuffer(b"".join(blocks), dtype="<i2"))
            print(f"{index:>3}  hlasitost {level:.4f} [{level_bar(level)}]  {info['name']} ({api})")
        except Exception as error:  # zařízení nejde otevřít (odpojené, obsazené, nepodporované)
            print(f"{index:>3}  nejde otevřít  {info['name']} ({api}): {str(error).splitlines()[0]}")
    if not found:
        print("Žádný mikrofon nenalezen. Je připojený a povolený v nastavení systému?")
        return
    print("\nSpusť s číslem vstupu, který měl při mluvení nejvyšší hlasitost, například:")
    print("  python listen.py --device 5")
    print("Když mají všechny hlasitost 0,0000, systém mikrofon aplikacím nepovoluje (viz README).")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="Manifest modelu (.json)")
    parser.add_argument("--device", help="Číslo nebo název mikrofonu (viz --list-devices)")
    parser.add_argument("--list-devices", action="store_true", help="Vypsat zvuková zařízení a skončit")
    parser.add_argument("--test-mic", action="store_true", help="Vyzkoušet všechny mikrofony a skončit")
    parser.add_argument("--cutoff", type=float, help="Přepsat probability_cutoff z manifestu")
    parser.add_argument("--window", type=int, help="Přepsat sliding_window_size z manifestu")
    parser.add_argument("--quiet", action="store_true", help="Neukazovat průběžně hlasitost a pravděpodobnost")
    parser.add_argument("--show", action="store_true", help=argparse.SUPPRESS)  # dřív nutné, teď výchozí
    args = parser.parse_args()

    if args.list_devices:
        print(sd.query_devices())
        return
    if args.test_mic:
        test_microphones()
        return

    model = MicroWakeWord.from_config(args.config)
    if args.cutoff is not None:
        model.probability_cutoff = args.cutoff
    if args.window is not None:
        model.sliding_window_size = args.window
        model._probabilities = type(model._probabilities)(maxlen=args.window)  # noqa: SLF001
    features = MicroWakeWordFeatures()
    device = int(args.device) if args.device and args.device.isdigit() else args.device

    blocks: queue.Queue[bytes] = queue.Queue()
    try:
        mic = Microphone(device, blocks.put)
    except (ValueError, sd.PortAudioError) as error:
        sys.exit(f"Mikrofon nejde otevřít ({error}). Zkus: python listen.py --test-mic")
    print(f"Mikrofon: {mic.name}  (jiný najde --test-mic)")
    print(
        f"Poslouchám „{model.wake_word}“ (práh {model.probability_cutoff:.2f}, "
        f"okno {model.sliding_window_size}). Ctrl+C ukončí."
    )
    if not args.quiet:
        print("Řádek dole: hlasitost mikrofonu a pravděpodobnost, že zaznělo wake-up slovo.")
    detections = 0
    episode = 0.0  # nejvyšší pravděpodobnost od chvíle, kdy začala růst
    silent_blocks = 0
    stream = mic.stream
    with stream:
        try:
            while True:
                try:
                    # S časovým limitem, aby Ctrl+C fungovalo i na Windows.
                    block = blocks.get(timeout=0.5)
                except queue.Empty:
                    continue
                peak = 0.0
                fired = False
                for chunk in features.process_streaming(block):
                    probability = model.process_streaming_prob(chunk) or 0.0
                    peak = max(peak, probability)
                    if probability > model.probability_cutoff:
                        fired = True
                        break
                level = level_of(np.frombuffer(block, dtype="<i2"))
                now = time.strftime("%H:%M:%S")
                if fired:
                    detections += 1
                    print(f"\r{now}  DETEKCE #{detections}  (p = {peak:.2f})".ljust(79))
                    # Jako zařízení: po spuštění začít znovu s čistým stavem.
                    model.reset()
                    features.reset()
                    episode = 0.0
                    continue
                episode = max(episode, peak) if peak > 0.1 or episode else 0.0
                if episode and peak < 0.1:
                    if episode >= 0.5:
                        print(f"\r{now}  skoro, ale ne (nejvýš p = {episode:.2f})".ljust(79))
                    episode = 0.0
                silent_blocks = silent_blocks + 1 if level < 0.00002 else 0
                if silent_blocks == 30:
                    print(
                        "\rMikrofon posílá ticho. Ve Windows: Nastavení → Ochrana osobních údajů (a zabezpečení)"
                        " → Mikrofon → povolit přístup i desktopovým aplikacím. Nebo najdi jiný: --test-mic"
                    )
                if not args.quiet:
                    prob = "#" * int(peak * 20)
                    print(f"\rhlasitost {level:.4f} [{level_bar(level)}]  p={peak:.2f} [{prob:<20}]", end="", flush=True)
        except KeyboardInterrupt:
            print(f"\nKonec, detekcí: {detections}")


if __name__ == "__main__":
    main()
