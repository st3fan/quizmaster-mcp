#!/bin/sh
set -eu

CDPATH= cd "$(dirname "$0")/.."

docker compose build --no-cache quizmaster
exec docker compose up --force-recreate --no-build quizmaster
