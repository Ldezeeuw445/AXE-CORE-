#!/usr/bin/env bash
# axe-autosync — houdt deze Mac vanzelf gelijk aan de andere.
#
# Draait elke 5 minuten via launchd (com.axe.autosync), op de Mac mini én de iMac.
#   1. Eigen commits op orchestrator die nog niet op GitHub staan → pushen.
#   2. Staat er op GitHub iets nieuws, of is de geïnstalleerde app niet uit
#      de huidige commit gebouwd → axe-bijwerken.sh (bouwen, installeren, starten).
#
# Er is één lijn: orchestrator. Wat daar in staat, staat binnen ~10 minuten op
# beide Macs in /Applications/AXE CORE.app. Onafgemaakt werk (gewijzigde,
# niet-gecommitte bestanden) raakt dit script nooit aan; dan wacht het.
#
# Log: ~/Library/Logs/axe-autosync.log
set -uo pipefail

HIER="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(git -C "$HIER" rev-parse --show-toplevel)"
APP_STEMPEL="/Applications/AXE CORE.app/Contents/Resources/axe-build-stamp.txt"
SLOT="${TMPDIR:-/tmp}/axe-autosync.lock"
MISLUKT="$HOME/Library/Logs/axe-autosync.mislukt"

log() { printf '%s  %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }

# Eén tegelijk. Een slot ouder dan 2 uur is van een run die is omgevallen.
if ! mkdir "$SLOT" 2>/dev/null; then
  if [[ -n "$(find "$SLOT" -maxdepth 0 -mmin +120 2>/dev/null)" ]]; then
    rm -rf "$SLOT"; mkdir "$SLOT" || exit 0
  else
    exit 0
  fi
fi
trap 'rm -rf "$SLOT"' EXIT

cd "$REPO" || exit 0
ENVF="$HIER/backend/axe_api/.env.local"
SBU="$(grep -E '^SUPABASE_URL=' "$ENVF" 2>/dev/null | head -1 | cut -d= -f2- | tr -d "\"'")"
SBK="$(grep -E '^SUPABASE_SERVICE_ROLE(_KEY)?=' "$ENVF" 2>/dev/null | head -1 | cut -d= -f2- | tr -d "\"'")"

# Vast zonder dat iemand het ziet (29 okt): de Mac mini draaide uren een oude
# app terwijl de iMac al bijgewerkt was, omdat deze checkout niet op
# orchestrator stond of open wijzigingen had. Dan stopt dit script, terecht,
# maar stil. Zit hij langer dan een uur vast om dezelfde reden, dan één melding
# in AXE (core_notifications), en pas weer bij een andere reden.
VAST_MAP="$HOME/.axe"
meld_vast() {  # $1 = reden, $2 = wat te doen
  mkdir -p "$VAST_MAP"
  local nu reden_oud sinds gemeld
  nu="$(date +%s)"
  reden_oud="$(cat "$VAST_MAP/autosync-vast-reden" 2>/dev/null || true)"
  if [[ "$reden_oud" != "$1" ]]; then
    printf '%s' "$1" > "$VAST_MAP/autosync-vast-reden"
    printf '%s' "$nu" > "$VAST_MAP/autosync-vast-sinds"
    rm -f "$VAST_MAP/autosync-vast-gemeld"
    return
  fi
  sinds="$(cat "$VAST_MAP/autosync-vast-sinds" 2>/dev/null || echo "$nu")"
  gemeld="$(cat "$VAST_MAP/autosync-vast-gemeld" 2>/dev/null || true)"
  if (( nu - sinds < 3600 )) || [[ "$gemeld" == "$1" || -z "$SBU" || -z "$SBK" ]]; then
    return
  fi
  local tekst body
  tekst="$(scutil --get LocalHostName 2>/dev/null || hostname -s) autosync is stuck for $(( (nu - sinds) / 3600 ))h: $1. The app here and its VPS deploys stay on an old version until this is fixed. $2"
  body="$(python3 -c 'import json,sys; print(json.dumps({"type":"warning","message":sys.argv[1][:1900]}))' "$tekst")"
  # De sleutel via stdin (-H @-), nooit als argument: dat staat in de proceslijst.
  if printf 'apikey: %s\nAuthorization: Bearer %s\n' "$SBK" "$SBK" \
       | curl -s -m 15 -o /dev/null -w '%{http_code}' -X POST "$SBU/rest/v1/core_notifications" \
           -H @- -H "Content-Type: application/json" -H "Prefer: return=minimal" -d "$body" | grep -q '^20'; then
    printf '%s' "$1" > "$VAST_MAP/autosync-vast-gemeld"
  fi
}
niet_meer_vast() { rm -f "$VAST_MAP"/autosync-vast-{reden,sinds,gemeld}; }

# Eén keer per dag: veilige caches opruimen en waarschuwen bij weinig ruimte
# (20 nov: beide Macs op 98%). Vóór de tak-controles, zodat het ook draait als
# de autosync om een andere reden stilstaat.
bash "$HIER/scripts/schijf-onderhoud.sh" 2>/dev/null || true

TAK="$(git rev-parse --abbrev-ref HEAD)"
# Een helper die de hoofdmap op zijn eigen tak liet staan (1 nov: de Mac mini op
# feat/notch-big-scale, al gemerged) legde de autosync dagen stil. Kost het niets,
# dan terug naar orchestrator: geen gewijzigde bestanden, en elke commit van deze
# tak staat al op GitHub (in orchestrator, of op de eigen tak daar).
if [[ "$TAK" != "orchestrator" && "$TAK" != "HEAD" && -z "$(git status --porcelain --untracked-files=no)" ]] \
   && git fetch -q origin orchestrator; then
  git fetch -q origin "$TAK" 2>/dev/null
  if git merge-base --is-ancestor HEAD origin/orchestrator \
     || { git rev-parse -q --verify "origin/$TAK" >/dev/null && git merge-base --is-ancestor HEAD "origin/$TAK"; }; then
    if git checkout -q orchestrator; then
      log "stond op '$TAK' (schoon, alles al op GitHub), terug naar orchestrator"
      TAK=orchestrator
    fi
  fi
fi
if [[ "$TAK" != "orchestrator" ]]; then
  log "staat op '$TAK', niet op orchestrator — overgeslagen"
  meld_vast "the checkout $REPO is on branch '$TAK', not orchestrator" \
    "Fix: cd $REPO && git checkout orchestrator. Agent work belongs in its own worktree under ~/.axe/werk, not in this checkout."
  exit 0
fi
GEWIJZIGD="$(git status --porcelain --untracked-files=no)"
# Een build die een bestand precies zo aanpast als GitHub het al heeft, is geen
# werk van iemand (30 okt: de Tauri-CLI zette macos-private-api in
# apps/axe-overlay/src-tauri/Cargo.toml, en de iMac stond een dag stil, met de
# VPS-updates erachter). Is elk gewijzigd bestand gelijk aan origin, dan terug
# naar HEAD en doorgaan: de merge hieronder brengt dezelfde inhoud terug.
if [[ -n "$GEWIJZIGD" ]] && git fetch -q origin orchestrator; then
  GELIJK=1
  while IFS= read -r pad; do
    [[ -z "$pad" ]] && continue
    git diff --quiet origin/orchestrator -- "$pad" || { GELIJK=0; break; }
  done < <(git diff --name-only HEAD)
  if [[ "$GELIJK" == 1 ]]; then
    git diff --name-only HEAD | while IFS= read -r pad; do git checkout -q HEAD -- "$pad"; done
    log "lokale wijzigingen waren al gelijk aan GitHub, teruggezet: $(printf '%s\n' "$GEWIJZIGD" | awk '{print $2}' | tr '\n' ' ')"
    GEWIJZIGD="$(git status --porcelain --untracked-files=no)"
  fi
fi
# Een Cargo.lock die de build zelf bijschrijft is geen handwerk (31 okt: cocoa en
# objc kwamen in src-tauri/Cargo.toml zonder lock; elke Tauri-build schreef ze
# erbij en beide Macs plus de VPS-updates stonden 4 nov uren stil). Bewaren in
# ~/.axe/autosync-bewaard en terugzetten: niets gaat verloren, niets blijft hangen.
if [[ -n "$GEWIJZIGD" ]]; then
  while IFS= read -r pad; do
    [[ "$pad" == *Cargo.lock ]] || continue
    BEWAAR_LOCK="$HOME/.axe/autosync-bewaard/$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$BEWAAR_LOCK/$(dirname "$pad")" && cp "$pad" "$BEWAAR_LOCK/$pad" \
      && git checkout -q HEAD -- "$pad" \
      && log "door de build bijgewerkte $pad bewaard in $BEWAAR_LOCK en teruggezet"
  done < <(git diff --name-only HEAD)
  GEWIJZIGD="$(git status --porcelain --untracked-files=no)"
fi
if [[ -n "$GEWIJZIGD" ]]; then
  # er wordt nu gewerkt; volgende ronde weer
  meld_vast "$(printf '%s\n' "$GEWIJZIGD" | wc -l | tr -d ' ') uncommitted file(s) in $REPO ($(printf '%s\n' "$GEWIJZIGD" | head -3 | awk '{print $2}' | tr '\n' ' '))" \
    "Fix: commit or stash them (git -C $REPO status)."
  exit 0
fi
niet_meer_vast

git fetch -q origin orchestrator || { log "fetch mislukt (offline?)"; exit 0; }

# Eigen werk eerst naar GitHub, zodat de andere Mac het ook krijgt.
if [[ "$(git rev-list --count origin/orchestrator..HEAD)" != "0" ]]; then
  if ! git pull -q --rebase origin orchestrator; then
    git rebase --abort 2>/dev/null
    log "eigen commits botsen met GitHub — handwerk nodig"
    exit 0
  fi
  AXE_PUSH_ORCHESTRATOR=1 git push -q origin HEAD:orchestrator && log "gepusht: $(git log -1 --format='%h %s')"
fi

# Een bouwbestand dat niet in git stond maar nu wel in orchestrator staat (1 nov:
# apps/axe-overlay/src-tauri/Cargo.lock) houdt de merge tegen. Opzij zetten in
# ~/.axe/autosync-bewaard, niet weggooien, en het nog eens proberen.
if ! FOUT="$(git merge -q --ff-only origin/orchestrator 2>&1)"; then
  BEWAAR="$HOME/.axe/autosync-bewaard/$(date +%Y%m%d-%H%M%S)"
  while IFS= read -r pad; do
    [[ -z "$pad" || ! -e "$pad" ]] && continue
    mkdir -p "$BEWAAR/$(dirname "$pad")" && mv "$pad" "$BEWAAR/$pad" && log "opzij gezet voor de merge: $pad -> $BEWAAR"
  done < <(printf '%s\n' "$FOUT" | sed -n 's/^\t//p')
  git merge -q --ff-only origin/orchestrator 2>/dev/null || log "merge met orchestrator lukt niet: $(printf '%s' "$FOUT" | head -2 | tr '\n' ' ')"
fi
# De focus-dief van de Mac mini (20 nov, gemeten in ~/.axe/focus.log): een met
# de hand gezette LaunchAgent com.axe.core met KeepAlive=true rond
# `open -a "AXE CORE.app"`. `open` stopt meteen, launchd start hem na 10 s
# opnieuw, en elke `open -a` activeert AXE -- dus elke ~10 s je toetsenbord
# kwijt, midden in een zin op het tweede scherm. Repareren waar hij staat:
# KeepAlive uit, `open -g` (op de achtergrond), één keer herladen.
AXE_PL="$HOME/Library/LaunchAgents/com.axe.core.plist"
if [[ -f "$AXE_PL" ]] && /usr/libexec/PlistBuddy -c "Print :KeepAlive" "$AXE_PL" 2>/dev/null | grep -q true; then
  launchctl bootout "gui/$(id -u)/com.axe.core" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Set :KeepAlive false" "$AXE_PL"
  if ! /usr/libexec/PlistBuddy -c "Print :ProgramArguments" "$AXE_PL" | grep -qE '^[[:space:]]+-g$'; then
    /usr/libexec/PlistBuddy -c "Add :ProgramArguments:1 string -g" "$AXE_PL"
  fi
  launchctl bootstrap "gui/$(id -u)" "$AXE_PL" 2>/dev/null || true
  log "com.axe.core: KeepAlive uit en open -g -- die pakte elke 10 s de focus"
fi
# De oude AXE Overlay (losse notch-app, sinds 9 nov in AXE zelf). Luka 20 nov:
# "ja haal maar weg". Naar de Prullenmand, niet definitief: terug te zetten.
OV_PL="$HOME/Library/LaunchAgents/nl.axe.overlay.plist"
if [[ -f "$OV_PL" || -d "/Applications/AXE Overlay.app" ]]; then
  launchctl bootout "gui/$(id -u)/nl.axe.overlay" 2>/dev/null || true
  pkill -x axe-overlay 2>/dev/null || true
  BAK="$HOME/.Trash/axe-overlay-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$BAK"
  for weg in "$OV_PL" "/Applications/AXE Overlay.app" /Applications/AXE\ Overlay.app.bak-*; do
    [[ -e "$weg" ]] && mv "$weg" "$BAK/" 2>/dev/null
  done
  log "oude AXE Overlay naar de Prullenmand ($BAK)"
fi
# Agent-worktrees opruimen, ELKE ronde en vóór de build (24 nov: op beide Macs
# 300+ mappen van 121 MB, schijf vol, build faalde). Komt uit de verse checkout,
# dus werkt ook als de app-build van deze Mac faalt. Open werk blijft altijd.
NODE_BIN="$(command -v node 2>/dev/null || ls /opt/homebrew/bin/node /usr/local/bin/node 2>/dev/null | head -1)"
if [[ -n "$NODE_BIN" && -d "$HOME/.axe/worktrees" ]]; then
  OPGERUIMD="$("$NODE_BIN" "$HIER/infra/computer-worker/ruim-worktrees.mjs" 2>&1 | tail -1)" && log "$OPGERUIMD"
fi
# De onafhankelijke bewaker bijwerken, ook als de API al luistert of de app
# deze ronde niet gebouwd wordt. De installer weigert een niet-agent-host.
if [[ -x "$HIER/backend/axe_api/.venv-local/bin/python" && -f "$HIER/backend/axe_api/.env.local" ]]; then
  if ! ENV_FILE="$HIER/backend/axe_api/.env.local" bash "$HIER/scripts/install-service-monitor-launchd.sh"; then
    log "service-bewaker kon niet worden bijgewerkt — zie ~/Library/Logs/axe-service-monitor.log"
  fi
fi
# AXE Algo 24/7 (Luka, 4 dec: "axe algo helemaal goed maken"): de headless
# tradingcyclus als LaunchAgent op de agent-host, ook met de app dicht. Bouwt de
# bundel alleen na een nieuwe commit. Uit: touch ~/.axe/desk-runner-uit
if [[ -x "$HIER/scripts/install-desk-runner-launchd.sh" ]]; then
  ENV_FILE="$HIER/backend/axe_api/.env.local" bash "$HIER/scripts/install-desk-runner-launchd.sh" \
    >> "$HOME/Library/Logs/axe-autosync.log" 2>&1 \
    || log "desk-runner kon niet worden bijgewerkt — zie ~/Library/Logs/axe-desk-runner.log"
fi
# De AXE Core API op de VPS zelf bijwerken (Luka, 28 okt: "ja auto deploy").
# Alleen op een Mac met de VPS-sleutel, alleen met een schone box en groene
# tests, en bij een slechte /health gaat het vanzelf terug: zie vps_sync.py auto.
# Uit: touch ~/.axe/auto-deploy-uit
if [[ -f "${AXE_VPS_KEY:-$HOME/.ssh/axe-core-vps}" ]]; then
  if ! SUPABASE_URL="$SBU" SUPABASE_SERVICE_ROLE="$SBK" python3 "$HIER/scripts/vps_sync.py" auto \
       >> "$HOME/Library/Logs/axe-autodeploy.log" 2>&1; then
    log "VPS-update wacht of is teruggezet — zie ~/Library/Logs/axe-autodeploy.log"
  fi
fi
# De schijf leefbaar houden (29 okt: Mac mini 90%, iMac 91% vol). Eens per dag,
# elke 3 uur boven 90%, en alleen wat vanzelf terugkomt: zie mac_opruimen.py.
# Uit: touch ~/.axe/opruimen-uit
if ! SUPABASE_URL="$SBU" SUPABASE_SERVICE_ROLE="$SBK" python3 "$HIER/scripts/mac_opruimen.py" \
     >> "$HOME/Library/Logs/axe-opruimen.log" 2>&1; then
  log "opruimen mislukt — zie ~/Library/Logs/axe-opruimen.log"
fi
# De Device Manager op de telefoon (30 okt): hangt hij aan deze Mac met een oude
# versie, dan bouwen en `adb install -r` -- alleen als Luka 5 min niets aanraakt,
# nooit verwijderen, één melding per uitkomst: zie android_bijwerken.py.
# Uit: touch ~/.axe/android-uit
if ! SUPABASE_URL="$SBU" SUPABASE_SERVICE_ROLE="$SBK" python3 "$HIER/scripts/android_bijwerken.py" \
     >> "$HOME/Library/Logs/axe-android.log" 2>&1; then
  log "android-update mislukt — zie ~/Library/Logs/axe-android.log"
fi

# Trading OS vanzelf live (Luka, 9 nov: "af = live"). Alleen op de Mac die
# tradingosapp.com serveert, met een schone ~/trading-os-app en als Luka 5 min
# niets aanraakt: zie tradingos-release.sh. Uit: touch ~/.axe/tradingos-release-uit
if [[ -x "$HIER/scripts/tradingos-release.sh" ]]; then
  SUPABASE_URL="$SBU" SUPABASE_SERVICE_ROLE="$SBK" "$HIER/scripts/tradingos-release.sh" \
    || log "Trading OS-release liep niet — zie ~/Library/Logs/tradingos-release.log"
fi

# De Trading OS-app (Tauri) zelf: alleen opnieuw bouwen als de schil (src-tauri/)
# op main veranderde; de site erin is altijd de live site. Zie tradingos-desktop.sh.
# Uit: touch ~/.axe/tradingos-desktop-uit
if [[ -x "$HIER/scripts/tradingos-desktop.sh" ]]; then
  SUPABASE_URL="$SBU" SUPABASE_SERVICE_ROLE="$SBK" "$HIER/scripts/tradingos-desktop.sh" \
    || log "Trading OS-app bouwen liep niet — zie ~/Library/Logs/tradingos-desktop.log"
fi

DOEL="$(git rev-parse --short HEAD)"
GEBOUWD="$(cat "$APP_STEMPEL" 2>/dev/null || true)"
[[ "$GEBOUWD" == "$DOEL" ]] && exit 0

# Is dezelfde commit al eens mislukt, niet elke 5 minuten opnieuw proberen.
if [[ "$(cat "$MISLUKT" 2>/dev/null)" == "$DOEL" ]]; then
  exit 0
fi

# Nooit bouwen terwijl Luka werkt (25 sep): een build trekt de 8 GB-Mac leeg en
# herstart AXE CORE onder zijn handen. Pas na 5 minuten niets aanraken, of
# meteen met AXE_NU=1 (bureaublad: "AXE nu bijwerken").
STIL=$(ioreg -c IOHIDSystem 2>/dev/null | awk '/HIDIdleTime/ {print int($NF/1000000000); exit}')
if [[ "${AXE_NU:-0}" != "1" && "${STIL:-0}" -lt 300 ]]; then
  exit 0
fi

log "app is ${GEBOUWD:-onbekend}, code is $DOEL — bouwen (laagste prioriteit)"
if taskpolicy -b nice -n 19 env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" SHELL=/bin/zsh TMPDIR="${TMPDIR:-/tmp}" \
     PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
     AXE_ACHTERGROND=1 /bin/bash "$HIER/scripts/axe-bijwerken.sh" >"$HOME/Library/Logs/axe-autosync-bouw.log" 2>&1; then
  rm -f "$MISLUKT"
  log "klaar: app draait op $DOEL"
else
  echo "$DOEL" > "$MISLUKT"
  log "bouw van $DOEL MISLUKT — zie ~/Library/Logs/axe-autosync-bouw.log"
  # 16 nov: op de Mac mini mislukte de bouw stil, halverwege `npm ci`. Die gooit
  # eerst node_modules weg, dus daarna faalde ook de Trading Team-job (vite-node
  # weg) en zei een manager "AI-tegoed op". Het buildlog stond alleen op die Mac.
  # Nu de laatste regels in AXE, zodat een manager (of Claude) het kan zien.
  if [[ -n "$SBU" && -n "$SBK" ]]; then
    STAART="$(tail -n 25 "$HOME/Library/Logs/axe-autosync-bouw.log" 2>/dev/null | tr -d '\033' | sed 's/\[[0-9;]*m//g' | tail -c 1400)"
    BODY="$(python3 -c 'import json,sys; print(json.dumps({"type":"warning","message":sys.argv[1][:1900]}))' \
      "$(scutil --get LocalHostName 2>/dev/null || hostname -s) app build of $DOEL FAILED; the previous app keeps running. Last lines of ~/Library/Logs/axe-autosync-bouw.log: $STAART")"
    printf 'apikey: %s\nAuthorization: Bearer %s\n' "$SBK" "$SBK" \
      | curl -s -m 15 -o /dev/null -X POST "$SBU/rest/v1/core_notifications" \
          -H @- -H "Content-Type: application/json" -H "Prefer: return=minimal" -d "$BODY" || true
  fi
  osascript -e "display notification \"Update $DOEL kon niet gebouwd worden; de vorige app blijft draaien.\" with title \"AXE CORE\"" 2>/dev/null || true
fi
