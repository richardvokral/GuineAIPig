#!/usr/bin/env bash
# Stáhne data pro trénink wake-up slova (asi 27 GB po rozbalení) do zadaného adresáře mimo repozitář.
# Použití: ./download.sh "$W/data"
set -euo pipefail
D=${1:?cílový adresář, např. "$W/data"}
mkdir -p "$D/neg" "$D/raw"
HF=https://huggingface.co/datasets
dl() { [ -s "$2" ] || curl -sSL --fail --retry 4 -o "$2" "$1"; }

# Hotové negativní spektrogramy microWakeWord (CC BY-NC 4.0).
for f in dinner_party_eval dinner_party no_speech speech; do
  if [ ! -d "$D/neg/$f" ]; then
    dl "$HF/kahrendt/microwakeword/resolve/main/$f.zip" "$D/raw/$f.zip"
    unzip -q "$D/raw/$f.zip" -d "$D/neg" && rm -f "$D/raw/$f.zip"
  fi
  echo "neg $f done"
done

# Hudba (MIT) a zvuky na pozadí (CC BY 4.0).
dl "$HF/mchl914/fma_xsmall/resolve/main/fma_xs.zip" "$D/raw/fma_xs.zip"
[ -d "$D/raw/fma" ] || (mkdir -p "$D/raw/fma" && unzip -q "$D/raw/fma_xs.zip" -d "$D/raw/fma")
echo "fma done"
dl "$HF/agkphysics/AudioSet/resolve/main/data/bal_train/00.parquet" "$D/raw/audioset_00.parquet"
echo "audioset done"

# Česká řeč FLEURS (CC BY 4.0): dev pro trénink, test pro měření falešných spuštění.
for s in dev test; do
  dl "$HF/google/fleurs/resolve/main/data/cs_cz/audio/$s.tar.gz" "$D/raw/fleurs_$s.tar.gz"
  [ -d "$D/raw/fleurs/$s" ] || (mkdir -p "$D/raw/fleurs" && tar -xzf "$D/raw/fleurs_$s.tar.gz" -C "$D/raw/fleurs")
  echo "fleurs $s done"
done
echo ALL_DONE
