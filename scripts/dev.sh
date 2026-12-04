#!/bin/sh
set -eu

CDPATH= cd "$(dirname "$0")/.."
exec docker compose -f compose.yaml -f docker-compose.dev.yaml up --build
