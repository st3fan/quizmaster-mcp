#!/bin/sh
set -eu

CDPATH= cd "$(dirname "$0")/.."

case "$#:${1:-}" in
    0:) docker compose build quizmaster ;;
    1:--clean) docker compose build --no-cache quizmaster ;;
    *) printf 'Usage: %s [--clean]\n' "$0" >&2; exit 2 ;;
esac

docker compose up -d --wait --no-build quizmaster
docker compose exec -T quizmaster node --input-type=module < scripts/check-preview.mjs
