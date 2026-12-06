"""Poslouchá mikrofon počítače a hlásí, když zazní „Ahoj morče“.

Test modelu na PC (Windows, macOS, Linux) dřív, než se dostane do Atomu. Běží stejný model
i stejný výpočet příznaků jako na zařízení (microWakeWord přes pymicro-wakeword), ale mikrofon,
zesílení a hluk se od Atomu liší: úspěch tady není důkaz, že model funguje na zařízení.

  python listen.py                     výchozí model a mikrofon
  python listen.py --show              navíc průběžná pravděpodobnost
  python listen.py --list-devices      seznam mikrofonů
  python listen.py --device 3 --cutoff 0.9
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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="Manifest modelu (.json)")
    parser.add_argument("--device", help="Číslo nebo název mikrofonu (viz --list-devices)")
    parser.add_argument("--list-devices", action="store_true", help="Vypsat zvuková zařízení a skončit")
    parser.add_argument("--cutoff", type=float, help="Přepsat probability_cutoff z manifestu")
    parser.add_argument("--window", type=int, help="Přepsat sliding_window_size z manifestu")
    parser.add_argument("--show", action="store_true", help="Průběžně ukazovat pravděpodobnost a hlasitost")
    args = parser.parse_args()

    if args.list_devices:
        print(sd.query_devices())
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

    def on_audio(data, _frames, _time, status) -> None:
        if status:
            print(status, file=sys.stderr)
        blocks.put(bytes(data))

    print(
        f"Poslouchám „{model.wake_word}“ (práh {model.probability_cutoff:.2f}, "
        f"okno {model.sliding_window_size}). Ctrl+C ukončí."
    )
    detections = 0
    peak = 0.0
    with sd.RawInputStream(
        samplerate=SAMPLE_RATE, blocksize=BLOCK, dtype="int16", channels=1, device=device, callback=on_audio
    ):
        try:
            while True:
                try:
                    # S časovým limitem, aby Ctrl+C fungovalo i na Windows.
                    block = blocks.get(timeout=0.5)
                except queue.Empty:
                    continue
                fired = False
                for chunk in features.process_streaming(block):
                    probability = model.process_streaming_prob(chunk) or 0.0
                    peak = max(peak, probability)
                    if probability > model.probability_cutoff:
                        fired = True
                        break
                if fired:
                    detections += 1
                    print(f"\r{time.strftime('%H:%M:%S')}  DETEKCE #{detections}  (p = {peak:.2f})" + " " * 30)
                    # Jako zařízení: po spuštění začít znovu s čistým stavem.
                    model.reset()
                    features.reset()
                    peak = 0.0
                elif args.show:
                    level = np.sqrt(np.mean(np.frombuffer(block, dtype="<i2").astype(np.float32) ** 2)) / 32768
                    bar = "#" * int(peak * 40)
                    print(f"\rp={peak:.2f} {bar:<40} hlasitost {level:.3f}", end="", flush=True)
                    peak = 0.0
        except KeyboardInterrupt:
            print(f"\nKonec, detekcí: {detections}")


if __name__ == "__main__":
    main()
