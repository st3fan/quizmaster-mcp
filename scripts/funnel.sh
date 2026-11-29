#!/bin/sh
set -eu

macos_cli=/Applications/Tailscale.app/Contents/MacOS/Tailscale

if command -v tailscale >/dev/null 2>&1; then
    tailscale_cli=tailscale
elif [ -x "$macos_cli" ]; then
    tailscale_cli=$macos_cli
else
    printf '%s\n' 'Tailscale CLI not found. Install Tailscale or add its CLI to PATH.' >&2
    exit 1
fi

printf '%s\n' 'With Quizmaster running on port 8787, append /mcp to the HTTPS URL printed by Funnel.'
exec "$tailscale_cli" funnel 8787
