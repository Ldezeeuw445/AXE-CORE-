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

# Bundel bouwen als de code veranderde. Laagste prioriteit; mislukt = de oude
# bundel blijft draaien.
DOEL="$(git -C "$HIER" rev-parse --short HEAD 2>/dev/null || echo onbekend)"
NIEUW=0
if [[ "$(cat "$MAP/stempel" 2>/dev/null)" != "$DOEL" ]]; then
  if [[ -x "$HIER/node_modules/.bin/vite" ]]; then
    if (cd "$HIER" && taskpolicy -b nice -n 19 npm run -s build:runner >"$MAP/bouw.log" 2>&1) \
       && [[ -s "$HIER/dist-runner/deskRunner.mjs" ]]; then
      cp "$HIER/dist-runner/deskRunner.mjs" "$MAP/deskRunner.mjs.nieuw" \
        && mv "$MAP/deskRunner.mjs.nieuw" "$MAP/deskRunner.mjs" \
        && printf '%s' "$DOEL" > "$MAP/stempel" && NIEUW=1 && log "bundel gebouwd uit $DOEL"
    else
      log "bundel bouwen mislukt — zie $MAP/bouw.log"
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
