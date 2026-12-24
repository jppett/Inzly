#!/usr/bin/env bash
# Measure the per-photo path against real houses: wall-clock time, tokens,
# estimated cost, and agreement with the reviewer's notes.
#
#   ANTHROPIC_API_KEY=... ./calibration/measure-per-photo.sh
#   ANTHROPIC_API_KEY=... ./calibration/measure-per-photo.sh --baseline
#
# --baseline also runs Noble Cir through the category path, so the two can be
# compared on the same house on the same day. That run is the slow, expensive
# one (minutes, and dollars rather than cents) — leave it off to spend cents.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -z "${ANTHROPIC_API_KEY:-}" ] && [ -z "${ANTHROPIC_AUTH_TOKEN:-}" ]; then
  echo "No ANTHROPIC_API_KEY set — this would measure the mock provider. Stopping." >&2
  exit 1
fi

review() { npx tsx src/review-cli.ts review "$@"; }
score() { npx tsx src/review-cli.ts score "$@"; }

echo "════ Noble Cir · per-photo ════"
review --mode per-photo --summary --label noble-cir-per-photo \
  --photos calibration/noble-cir.photos.txt \
  --address "10552 Noble Cir N, Brooklyn Park MN" --price 657000 --year 2013 \
  --out calibration/noble-cir-per-photo.bundle.json
score --bundle calibration/noble-cir-per-photo.bundle.json \
  --expectations calibration/noble-cir.expectations.json

echo
echo "════ Camden · per-photo ════"
review --mode per-photo --summary --label camden-per-photo \
  --photos calibration/camden.photos.txt \
  --out calibration/camden-per-photo.bundle.json

if [ "${1:-}" = "--baseline" ]; then
  echo
  echo "════ Noble Cir · per-category (baseline) ════"
  review --mode per-category --summary --label noble-cir-per-category \
    --photos calibration/noble-cir.photos.txt \
    --address "10552 Noble Cir N, Brooklyn Park MN" --price 657000 --year 2013 \
    --out calibration/noble-cir-per-category.bundle.json
  score --bundle calibration/noble-cir-per-category.bundle.json \
    --expectations calibration/noble-cir.expectations.json
fi
