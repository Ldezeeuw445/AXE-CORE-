#!/usr/bin/env bash
# AXE Algo 24/7 op de Mac mini: de headless tradingcyclus als LaunchAgent
# (com.axe.desk-runner). Draait ook als de AXE CORE-app dicht is. De lease in
# Supabase zorgt dat app, telefoon en deze runner nooit tegelijk dezelfde
# cyclus draaien.
#
# De autosync roept dit elke ronde aan; het is idempotent:
#   - alleen op de agent-host (AXE_MAC_EXECUTOR=1 in .env.local), nooit op de iMac;
#   - bundel opnieuw bouwen als de commit veranderde;
#   - plist alleen vervangen als hij anders is, runner herstarten na een nieuwe bundel.
#
# Uit:   touch ~/.axe/desk-runner-uit   (stopt en verwijdert de LaunchAgent)
# Droog: touch ~/.axe/desk-runner-droog (alleen melden, niets handelen)
# Log:   ~/Library/Logs/axe-desk-runner.log   Status: ~/.axe/desk-runner/health.json
set -uo pipefail
[[ "$(uname -s)" == "Darwin" ]] || exit 0
# launchd geeft de autosync alleen /usr/bin:/bin:/usr/sbin:/sbin. Daar staat geen
# npm of node (4 dec: de eerste bundel werd daardoor nooit gebouwd, stil).
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

HIER="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENVF="${ENV_FILE:-$HIER/backend/axe_api/.env.local}"
LABEL="com.axe.desk-runner"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
MAP="$HOME/.axe/desk-runner"
DOMEIN="gui/$(id -u)"
log() { printf '%s  desk-runner: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }

if [[ -f "$HOME/.axe/desk-runner-uit" ]]; then
  if [[ -f "$PLIST" ]]; then
    launchctl bootout "$DOMEIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    log "uitgezet (~/.axe/desk-runner-uit)"
  fi
  exit 0
fi
[[ -f "$ENVF" ]] || exit 0
grep -qE '^AXE_MAC_EXECUTOR=["'"'"']?1' "$ENVF" || exit 0   # alleen de agent-host

mkdir -p "$MAP" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

# Eén melding in AXE (core_notifications) per mislukte commit, met de staart
# van het bouwlog. De sleutel via stdin, nooit als argument.
meld() {
  local sbu sbk body
  sbu="$(grep -E '^SUPABASE_URL=' "$ENVF" | head -1 | cut -d= -f2- | tr -d "\"'")"
  sbk="$(grep -E '^SUPABASE_SERVICE_ROLE(_KEY)?=' "$ENVF" | head -1 | cut -d= -f2- | tr -d "\"'")"
  [[ -n "$sbu" && -n "$sbk" ]] || return 0
  body="$(python3 -c 'import json,sys; print(json.dumps({"type":"warning","message":sys.argv[1][:1900]}))' "$1")" || return 0
  printf 'apikey: %s\nAuthorization: Bearer %s\n' "$sbk" "$sbk" \
    | curl -s -m 15 -o /dev/null -X POST "$sbu/rest/v1/core_notifications" \
        -H @- -H "Content-Type: application/json" -H "Prefer: return=minimal" -d "$body" || true
}

# Bundel bouwen als de code veranderde. Laagste prioriteit; mislukt = de oude
# bundel blijft draaien.
DOEL="$(git -C "$HIER" rev-parse --short HEAD 2>/dev/null || echo onbekend)"
NIEUW=0
if [[ "$(cat "$MAP/stempel" 2>/dev/null)" != "$DOEL" && "$(cat "$MAP/mislukt" 2>/dev/null)" != "$DOEL" ]]; then
  if ! command -v npm >/dev/null 2>&1; then
    log "geen npm in PATH ($PATH) — bundel wacht"
  elif [[ -x "$HIER/node_modules/.bin/vite" ]]; then
    if (cd "$HIER" && taskpolicy -b nice -n 19 npm run -s build:runner >"$MAP/bouw.log" 2>&1) \
       && [[ -s "$HIER/dist-runner/deskRunner.mjs" ]]; then
      cp "$HIER/dist-runner/deskRunner.mjs" "$MAP/deskRunner.mjs.nieuw" \
        && mv "$MAP/deskRunner.mjs.nieuw" "$MAP/deskRunner.mjs" \
        && printf '%s' "$DOEL" > "$MAP/stempel" && rm -f "$MAP/mislukt" && NIEUW=1 && log "bundel gebouwd uit $DOEL"
    else
      printf '%s' "$DOEL" > "$MAP/mislukt"
      log "bundel bouwen mislukt — zie $MAP/bouw.log"
      meld "$(scutil --get LocalHostName 2>/dev/null || hostname -s) AXE Algo runner: building the bundle for $DOEL FAILED, so AXE Algo does not run 24/7 here. Last lines of ~/.axe/desk-runner/bouw.log: $(tail -n 12 "$MAP/bouw.log" 2>/dev/null | tail -c 900)"
    fi
  else
    log "geen node_modules in $HIER — bundel wacht op de app-build"
  fi
fi
[[ -s "$MAP/deskRunner.mjs" ]] || exit 0

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
cat > "$TMP" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$HIER/scripts/desk-runner-mac.sh</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>ENV_FILE</key>
    <string>$ENVF</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>$HOME/Library/Logs/axe-desk-runner.log</string>
  <key>StandardErrorPath</key>
  <string>$HOME/Library/Logs/axe-desk-runner.log</string>
</dict>
</plist>
PLIST
plutil -lint "$TMP" >/dev/null || { log "plist ongeldig"; exit 1; }

if ! cmp -s "$TMP" "$PLIST"; then
  launchctl bootout "$DOMEIN/$LABEL" 2>/dev/null || true
  cp "$TMP" "$PLIST" && chmod 644 "$PLIST"
  launchctl bootstrap "$DOMEIN" "$PLIST" && log "LaunchAgent geïnstalleerd"
elif ! launchctl print "$DOMEIN/$LABEL" >/dev/null 2>&1; then
  launchctl bootstrap "$DOMEIN" "$PLIST" && log "LaunchAgent opnieuw geladen"
elif [[ "$NIEUW" == 1 ]]; then
  launchctl kickstart -k "$DOMEIN/$LABEL" && log "herstart op $DOEL"
fi

# Hangt de runner (laatste tik ouder dan 5 min, terwijl hij draait)? Herstarten.
if [[ -f "$MAP/health.json" && -n "$(find "$MAP/health.json" -mmin +5 2>/dev/null)" ]] \
   && launchctl print "$DOMEIN/$LABEL" 2>/dev/null | grep -q 'state = running'; then
  launchctl kickstart -k "$DOMEIN/$LABEL" && log "geen tik in 5 min — herstart"
fi
exit 0
