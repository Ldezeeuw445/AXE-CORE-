#!/usr/bin/env bash
# De headless tradingcyclus (src/app/deskRunner.ts) op de Mac mini.
# Gestart door launchd (com.axe.desk-runner, zie install-desk-runner-launchd.sh).
#
# De service-role-sleutel staat NIET in de plist: die leest dit script bij elke
# start uit backend/axe_api/.env.local, dezelfde die de autosync al gebruikt.
# Droog draaien (niets claimen, niets handelen): touch ~/.axe/desk-runner-droog
set -uo pipefail

HIER="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENVF="${ENV_FILE:-$HIER/backend/axe_api/.env.local}"
MAP="$HOME/.axe/desk-runner"
BUNDEL="$MAP/deskRunner.mjs"

lees() { grep -E "^$1=" "$ENVF" 2>/dev/null | head -1 | cut -d= -f2- | tr -d "\"'"; }

SBU="$(lees SUPABASE_URL)"
SBK="$(lees SUPABASE_SERVICE_ROLE_KEY)"
[[ -n "$SBK" ]] || SBK="$(lees SUPABASE_SERVICE_ROLE)"
UID_AXE="$(lees AXE_RUNNER_USER_ID)"
[[ -n "$UID_AXE" ]] || UID_AXE="acff7a12-1111-481d-a7a9-cc07583b8069"

if [[ -z "$SBK" || ! -f "$BUNDEL" ]]; then
  echo "{\"event\":\"refused\",\"reason\":\"no service key in $ENVF or no bundle at $BUNDEL\"}"
  # launchd herstart na ThrottleInterval; niet in een snelle lus blijven hangen.
  sleep 300
  exit 1
fi

NODE_BIN="$(command -v node 2>/dev/null || ls /opt/homebrew/bin/node /usr/local/bin/node 2>/dev/null | head -1)"
if [[ -z "$NODE_BIN" ]]; then
  echo '{"event":"refused","reason":"node not found in PATH, /opt/homebrew/bin or /usr/local/bin"}'
  sleep 300
  exit 1
fi
DROOG=""
[[ -f "$HOME/.axe/desk-runner-droog" ]] && DROOG=1

exec env \
  AXE_SUPABASE_URL="$SBU" \
  AXE_SUPABASE_SERVICE_ROLE_KEY="$SBK" \
  AXE_RUNNER_USER_ID="$UID_AXE" \
  AXE_RUNNER_KIND=mac \
  AXE_RUNNER_DRY="$DROOG" \
  AXE_RUNNER_STATE_FILE="$MAP/state.json" \
  AXE_RUNNER_HEALTH_FILE="$MAP/health.json" \
  "$NODE_BIN" "$BUNDEL"
