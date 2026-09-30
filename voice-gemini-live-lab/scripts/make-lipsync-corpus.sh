#!/bin/sh
# Builds the lip-sync corpus (macOS): every sentence in tests/lipsync/sentences.txt,
# spoken by eight system voices, with word start times.
#   sh scripts/make-lipsync-corpus.sh [out-dir]      (default: .cache/lipsync-corpus.nosync)
# Then: node tests/lipsync/benchmark.mjs <out-dir>   and   node tests/lipsync/calibrate.mjs <out-dir>
set -e
cd "$(dirname "$0")/.."
OUT="${1:-.cache/lipsync-corpus.nosync}"
mkdir -p "$OUT"
BIN="$OUT/tts-marks"
swiftc -O scripts/tts-marks.swift -o "$BIN"
cp tests/lipsync/sentences.txt "$OUT/sentences.txt"
i=0
while IFS= read -r line; do
  [ -n "$line" ] || continue
  for v in Samantha:en-US Daniel:en-GB Karen:en-AU Moira:en-IE Rishi:en-IN Tessa:en-ZA Reed:en-US Flo:en-US; do
    name="${v%%:*}"
    "$BIN" "$v" "$OUT/$(printf '%02d' "$i")-$name" "$line" > /dev/null
  done
  i=$((i + 1))
done < tests/lipsync/sentences.txt
echo "$(ls "$OUT"/*.wav | wc -l | tr -d ' ') clips in $OUT"
