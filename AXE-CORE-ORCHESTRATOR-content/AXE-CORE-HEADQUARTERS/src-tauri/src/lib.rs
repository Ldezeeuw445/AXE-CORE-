// De twee achtergronddienst-modules zijn desktop-only: `diensten` start npm en
// uvicorn op deze Mac, `launchd` praat met macOS launchd. In een APK bestaat
// geen van beide, dus daar hoort de code niet eens gecompileerd te worden.
#[cfg(desktop)]
mod diensten;
#[cfg(desktop)]
mod launchd;
#[cfg(desktop)]
mod launcher;
#[cfg(desktop)]
mod omzetten;
#[cfg(desktop)]
mod notchknoppen;
#[cfg(desktop)]
mod webpagina;
#[cfg(desktop)]
mod widgets;
mod gesture_lock;
mod scherm_slot;
mod ontgrendelen;

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::{Emitter, Manager};
// Menu, tray en venster-events bestaan alleen op desktop (achter de tray-icon-
// feature). Op mobiel zijn die modules er niet, dus de import is desktop-only.
#[cfg(desktop)]
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    WindowEvent,
};

#[derive(serde::Serialize)]
struct VaultFile {
    relative_path: String,
    content: String,
    mtime_ms: u64,
}

fn safe_vault_path(vault_root: &str, relative: &str) -> Result<PathBuf, String> {
    let root = PathBuf::from(vault_root);
    if !root.is_absolute() {
        return Err("Vault path must be absolute".into());
    }
    let rel = relative.trim().trim_start_matches('/');
    if rel.is_empty() {
        return Err("Empty relative path".into());
    }
    for c in Path::new(rel).components() {
        match c {
            Component::Normal(_) => {}
            _ => return Err(format!("Illegal path component in '{relative}'")),
        }
    }
    let full = root.join(rel);
    let root_c = root.canonicalize().unwrap_or(root.clone());
    if let Ok(full_c) = full.canonicalize() {
        if !full_c.starts_with(&root_c) {
            return Err("Path escapes vault root".into());
        }
        return Ok(full_c);
    }
    if let Some(parent) = full.parent() {
        if parent.exists() {
            let parent_c = parent.canonicalize().map_err(|e| e.to_string())?;
            if !parent_c.starts_with(&root_c) && parent_c != root_c {
                return Err("Path escapes vault root".into());
            }
        }
    }
    Ok(full)
}

#[tauri::command]
fn write_vault_file(vault_root: String, relative_path: String, content: String) -> Result<(), String> {
    let full = safe_vault_path(&vault_root, &relative_path)?;
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir: {e}"))?;
    }
    fs::write(&full, content).map_err(|e| format!("write: {e}"))?;
    Ok(())
}

#[tauri::command]
fn read_vault_file(vault_root: String, relative_path: String) -> Result<String, String> {
    let full = safe_vault_path(&vault_root, &relative_path)?;
    fs::read_to_string(&full).map_err(|e| format!("read: {e}"))
}

#[tauri::command]
fn vault_path_exists(path: String) -> bool {
    Path::new(&path).is_dir()
}

/// Recursively lists every .md file under `{vault_root}/{subfolder}`, for the
/// Core <- disk half of vault sync (the AXE/ subtree only — never the user's
/// whole personal vault, so this can't accidentally ingest unrelated private
/// notes into Supabase memory).
#[tauri::command]
fn list_vault_files(vault_root: String, subfolder: String) -> Result<Vec<VaultFile>, String> {
    let root = safe_vault_path(&vault_root, &subfolder)?;
    let mut out = Vec::new();
    if !root.is_dir() {
        return Ok(out);
    }
    let mut stack = vec![root.clone()];
    while let Some(dir) = stack.pop() {
        let entries = fs::read_dir(&dir).map_err(|e| format!("readdir {}: {e}", dir.display()))?;
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            let content = match fs::read_to_string(&path) {
                Ok(c) => c,
                Err(_) => continue, // skip unreadable/binary files rather than fail the whole sync
            };
            let mtime_ms = fs::metadata(&path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let rel_in_subfolder = path
                .strip_prefix(&root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            let relative_path = format!("{}/{}", subfolder.trim_matches('/'), rel_in_subfolder);
            out.push(VaultFile { relative_path, content, mtime_ms });
        }
    }
    Ok(out)
}

#[tauri::command]
fn ensure_vault_dir(vault_root: String, relative_dir: String) -> Result<(), String> {
    let full = safe_vault_path(&vault_root, &relative_dir)?;
    fs::create_dir_all(&full).map_err(|e| format!("mkdir: {e}"))?;
    Ok(())
}

/// Welke machine dit is. De webview riep `platform_info` al aan
/// (axeDeviceService.ts), maar het commando bestond niet: beide Macs heetten in
/// core_axe_devices "Mac", en "open NorthSea Desk op me iMac" kon de iMac niet
/// van de Mac mini onderscheiden (29 okt).
#[tauri::command]
fn platform_info() -> serde_json::Value {
    serde_json::json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "hostname": hostnaam(),
    })
}

/// Seconden sinds de laatste toets of muisbeweging, systeembreed: ook typen in
/// een andere app telt. ADR-01 (9 nov): het apparaat waar Luka zit, mag
/// luisteren als meerdere Macs "hey AXE" horen. Leest HIDIdleTime (ns) uit
/// IOHIDSystem; None als dat niet lukt (dan beslist de vaste volgorde).
#[tauri::command]
fn systeem_idle_s() -> Option<f64> {
    let uit = std::process::Command::new("/usr/sbin/ioreg")
        .args(["-c", "IOHIDSystem", "-d", "4"])
        .output()
        .ok()?;
    idle_uit_ioreg(&String::from_utf8_lossy(&uit.stdout))
}

/// De apps die nu open zijn, zoals het Dock ze toont (BOUWLIJST notch-peeks,
/// 3 dec: "app open/dicht"). Alleen gewone apps (activationPolicy Regular =
/// 0): geen achtergrondhelpers of menubalk-agents, anders peekt de notch elke
/// keer dat een XPC-dienst opstart. Alleen lezen; leeg buiten macOS.
#[tauri::command]
fn lopende_apps() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        use cocoa::base::{id, nil};
        use objc::{class, msg_send, sel, sel_impl};
        let mut uit = Vec::new();
        unsafe {
            let ws: id = msg_send![class!(NSWorkspace), sharedWorkspace];
            let apps: id = msg_send![ws, runningApplications];
            if apps == nil {
                return uit;
            }
            let n: usize = msg_send![apps, count];
            for i in 0..n {
                let a: id = msg_send![apps, objectAtIndex: i];
                let beleid: i64 = msg_send![a, activationPolicy];
                if beleid != 0 {
                    continue;
                }
                let naam: id = msg_send![a, localizedName];
                if naam == nil {
                    continue;
                }
                let c: *const std::os::raw::c_char = msg_send![naam, UTF8String];
                if !c.is_null() {
                    uit.push(std::ffi::CStr::from_ptr(c).to_string_lossy().into_owned());
                }
            }
        }
        uit
    }
    #[cfg(not(target_os = "macos"))]
    {
        Vec::new()
    }
}

fn idle_uit_ioreg(tekst: &str) -> Option<f64> {
    let regel = tekst.lines().find(|r| r.contains("\"HIDIdleTime\""))?;
    let ns: f64 = regel.rsplit('=').next()?.trim().parse().ok()?;
    Some(ns / 1_000_000_000.0)
}

#[cfg(test)]
mod idle_tests {
    #[test]
    fn leest_hid_idle_time() {
        let t = "    | |     \"HIDIdleTime\" = 104560935833\n";
        assert_eq!(super::idle_uit_ioreg(t).map(|s| s.round()), Some(105.0));
        assert_eq!(super::idle_uit_ioreg("niets"), None);
    }
}

fn hostnaam() -> Option<String> {
    let lees = |programma: &str, args: &[&str]| -> Option<String> {
        let uit = std::process::Command::new(programma).args(args).output().ok()?;
        let naam = String::from_utf8_lossy(&uit.stdout).trim().to_string();
        (uit.status.success() && !naam.is_empty()).then_some(naam)
    };
    // LocalHostName is de vaste Bonjour-naam (main-imac-luka); `hostname` kan
    // per netwerk wisselen.
    #[cfg(target_os = "macos")]
    if let Some(naam) = lees("/usr/sbin/scutil", &["--get", "LocalHostName"]) {
        return Some(naam);
    }
    lees("hostname", &["-s"])
}


/// Pin the AXE float notch to an absolute top-left frame (logical points, top-left origin).
/// Tauri/wry `set_position` is clamped under the menu bar (~y=30); NSWindow setFrame is not.
/// AppKit setFrame must run on the main thread (same pattern as axe-overlay pin_overlay_frame).
#[tauri::command]
fn dock_notch_frame(app: tauri::AppHandle, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc::{class, msg_send, sel, sel_impl};
        let on_main: bool = unsafe { msg_send![class!(NSThread), isMainThread] };
        if !on_main {
            let app2 = app.clone();
            let (tx, rx) = std::sync::mpsc::channel();
            app.run_on_main_thread(move || {
                let _ = tx.send(dock_notch_frame_inner(&app2, x, y, w, h));
            })
            .map_err(|e| e.to_string())?;
            return rx
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap_or_else(|_| Err("dock_notch_frame: main-thread timeout".into()));
        }
        return dock_notch_frame_inner(&app, x, y, w, h);
    }
    #[cfg(not(target_os = "macos"))]
    {
        dock_notch_frame_inner(&app, x, y, w, h)
    }
}

/// Doorzichtig notch-venster: geen OS-schaduw, geen ondoorzichtige backing.
/// Anders tekent macOS een rechthoek achter CSS-radius → donkere hoek-streepjes.
#[cfg(target_os = "macos")]
fn macos_notch_window_shape(ns_win: cocoa::base::id) {
    use cocoa::base::{id, NO};
    use objc::{class, msg_send, sel, sel_impl};
    unsafe {
        let _: () = msg_send![ns_win, setOpaque: NO];
        let _: () = msg_send![ns_win, setHasShadow: NO];
        let clear: id = msg_send![class!(NSColor), clearColor];
        let _: () = msg_send![ns_win, setBackgroundColor: clear];
    }
}

fn dock_notch_frame_inner(app: &tauri::AppHandle, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
    let win = app
        .get_webview_window("axe-float-axe")
        .or_else(|| app.get_webview_window("AXE"))
        .ok_or_else(|| "axe float window missing".to_string())?;
    #[cfg(target_os = "macos")]
    {
        use cocoa::base::{id, nil, YES};
        use cocoa::foundation::{NSPoint, NSRect, NSSize};
        use objc::{class, msg_send, sel, sel_impl};

        let ns_win = win.ns_window().map_err(|e| e.to_string())? as id;
        macos_notch_window_shape(ns_win);
        unsafe {
            // NSStatusWindowLevel (25): allowed over the menu bar / notch strip.
            let _: () = msg_send![ns_win, setLevel: 25_i64];
            // Het scherm waar de aanroeper om vraagt, en anders het primaire.
            //
            // Hier stond alleen die tweede helft: altijd het primaire scherm,
            // en dan de x van de aanroeper DAARIN vastgeklemd. De JS-kant
            // rekent inmiddels met currentMonitor, dus die x hoort bij het
            // scherm waar Luka zit -- en werd hier stil teruggezet naar de
            // rechterrand van het eerste scherm. Een altijd-aanwezige balk
            // die altijd op je andere monitor staat, is altijd afwezig.
            //
            // De x is de probe en niet de y: Cocoa rekent y van onderaf en de
            // aanroeper van bovenaf, dus alleen x betekent in beide hetzelfde.
            let probe_x = x + w / 2.0;
            let mut screen: id = msg_send![class!(NSScreen), mainScreen];
            let screens: id = msg_send![class!(NSScreen), screens];
            if screens != nil {
                let count: usize = msg_send![screens, count];
                let mut gekozen: id = nil;
                for i in 0..count {
                    let s: id = msg_send![screens, objectAtIndex: i];
                    if s.is_null() || s == nil {
                        continue;
                    }
                    let sf: NSRect = msg_send![s, frame];
                    if probe_x >= sf.origin.x && probe_x < sf.origin.x + sf.size.width {
                        gekozen = s;
                        break;
                    }
                }
                if gekozen == nil {
                    // Geen scherm bevat die x (scherm losgekoppeld of de JS
                    // kant kon de monitor niet bepalen): dan het primaire --
                    // origin dichtst bij (0,0) en het grootste vlak.
                    let mut best: id = screen;
                    let mut best_score = f64::MAX;
                    for i in 0..count {
                        let s: id = msg_send![screens, objectAtIndex: i];
                        if s.is_null() || s == nil {
                            continue;
                        }
                        let sf: NSRect = msg_send![s, frame];
                        let score = sf.origin.x.abs() + sf.origin.y.abs()
                            - (sf.size.width * sf.size.height) * 1e-9;
                        if score < best_score {
                            best_score = score;
                            best = s;
                        }
                    }
                    gekozen = best;
                }
                if !gekozen.is_null() && gekozen != nil {
                    screen = gekozen;
                }
            }
            if screen.is_null() || screen == nil {
                return Err("no screen for notch window".into());
            }
            let sf: NSRect = msg_send![screen, frame];
            // Vlak tegen de fysieke bovenrand, dus óver de menubalk heen.
            //
            // Hier stond `visibleFrame`, en die begint ONDER de menubalk. De
            // notch hing daardoor een strook lager en voelde als een zwevend
            // paneel, terwijl zijn bovenkant recht is en zijn onderkant rond
            // -- de vorm van iets dat tegen de schermrand aan zit. `frame` is
            // het hele scherm, en op NSStatusWindowLevel (25, hierboven
            // gezet) mag een venster daar ook echt bovenop staan.
            let top_y = sf.origin.y + sf.size.height;
            let cocoa_y = top_y - h;
            // Keep caller's x (already centered on primary in JS); clamp into this screen.
            let x_clamped = x.max(sf.origin.x).min(sf.origin.x + sf.size.width - w);
            let frame = NSRect::new(NSPoint::new(x_clamped, cocoa_y), NSSize::new(w, h));
            let _: () = msg_send![ns_win, setFrame: frame display: YES];
            // Wat macOS er echt van maakte, naar ~/.axe/notch.log. Op de Mac
            // mini hing hij op 6 nov nog lager terwijl de iMac al op y=0
            // stond, en daar kan niemand vanaf de iMac meten. Met deze regel
            // staat er zwart op wit of macOS hem klemde (top < schermtop) of
            // dat hij op het verkeerde scherm landde.
            let echt: NSRect = msg_send![ns_win, frame];
            let niveau: i64 = msg_send![ns_win, level];
            #[cfg(desktop)]
            log_regel(
                "notch.log",
                &format!(
                    "scherm_top={} venster_top={} x={} b={} h={} niveau={}",
                    top_y,
                    echt.origin.y + echt.size.height,
                    echt.origin.x,
                    echt.size.width,
                    echt.size.height,
                    niveau
                ),
            );
            // De y van de aanroeper blijft ongebruikt: de bovenrand van het
            // gekozen scherm is bepalend, en die rekenen we hier zelf uit.
            let _ = y;
        }
        // Hier stond `win.set_always_on_top(true)` met daarna een tweede
        // plaatsing. Dat was de reden dat de notch ná 0b5d25f8 nog steeds
        // 30pt lager hing (gemeten op de iMac, 6 nov: y=30, laag 5).
        //
        // tao zet bij set_always_on_top het niveau op NSFloatingWindowLevel
        // (3), en dat ASYNCHROON via de main queue -- het landt dus ná het
        // niveau 25 hierboven. Op niveau 3 klemt macOS elk setFrame onder de
        // menubalk; op 25 mag een randloos venster tegen de bovenrand. Zelf
        // gemeten met een kaal NSWindow: borderless L25 → top 1440, dezelfde
        // setFrame op L3 → 1410. De tweede plaatsing die het moest herstellen
        // gebeurde dus precies op het niveau waarop het niet kan.
        //
        // Niveau 25 is al "altijd bovenop" (hoger dan floating), dus de
        // aanroep was ook overbodig. Nooit meer set_always_on_top op dit
        // venster, ook niet vanuit JS (FloatAxe.tsx).
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        use tauri::LogicalPosition;
        use tauri::LogicalSize;
        win.set_size(tauri::Size::Logical(LogicalSize::new(w, h)))
            .map_err(|e| e.to_string())?;
        win.set_position(tauri::Position::Logical(LogicalPosition::new(x, y)))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
struct LookState {
    look: String,
}

fn read_shared_look() -> LookState {
    let raw = std::env::var_os("HOME")
        .and_then(|h| fs::read_to_string(PathBuf::from(h).join(".axe").join("look")).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| s == "black" || s == "glass")
        .unwrap_or_else(|| "glass".to_string());
    LookState { look: raw }
}

#[tauri::command]
fn get_axe_look() -> LookState {
    read_shared_look()
}

#[tauri::command]
fn show_main_window(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    log_regel("focus.log", "aanroep=show_main_window");
    if let Some(win) = app.get_webview_window("main") {
        win.show().map_err(|e| e.to_string())?;
        win.set_focus().map_err(|e| e.to_string())?;
        #[cfg(desktop)]
        win.unminimize().ok();
    }
    Ok(())
}

/// Wat Claude Code nu doet, voor de notch (18 nov). Geschreven door
/// scripts/claude-notch-hook.py naar ~/.axe/claude-live.json. Alleen lezen,
/// hooguit 256 kB; ontbreekt het bestand dan is er gewoon geen Claude-sessie.
#[tauri::command]
fn lees_claude_live() -> Option<String> {
    let home = std::env::var_os("HOME")?;
    let pad = PathBuf::from(home).join(".axe").join("claude-live.json");
    if fs::metadata(&pad).map(|m| m.len() > 256 * 1024).unwrap_or(true) {
        return None;
    }
    fs::read_to_string(pad).ok()
}

/// Git-wijzigingen van een projectmap, voor het rand-paneel (2 dec):
/// `git diff --stat HEAD` (gewijzigd t.o.v. de laatste commit) plus
/// `git status --porcelain` (ongetrackt), als kale tekst -- het parsen zit
/// in domain/overlay/randPaneel.ts waar het te toetsen is. Alleen een
/// bestaande map onder de homedir; git zelf weigert alles wat geen repo is.
#[tauri::command]
fn git_wijzigingen(pad: String) -> Result<String, String> {
    let home = std::env::var_os("HOME").ok_or_else(|| "HOME niet gezet".to_string())?;
    let p = PathBuf::from(&pad);
    if !p.is_dir() || !p.starts_with(PathBuf::from(&home)) {
        return Err("geen map onder de homedir".into());
    }
    let diff = std::process::Command::new("/usr/bin/git")
        .args(["-C", &pad, "diff", "--stat", "HEAD"])
        .output()
        .map_err(|e| e.to_string())?;
    let status = std::process::Command::new("/usr/bin/git")
        .args(["-C", &pad, "status", "--porcelain"])
        .output()
        .map_err(|e| e.to_string())?;
    Ok(format!(
        "{}\n-- ongetrackt --\n{}",
        String::from_utf8_lossy(&diff.stdout),
        String::from_utf8_lossy(&status.stdout)
    ))
}

/// Luka's antwoord uit de notch op een toestemmingsvraag van Claude Code
/// (18 nov). De hook (scripts/claude-notch-hook.py) wacht hooguit 25 s op
/// ~/.axe/claude-antwoorden/<id>.json. Alleen een id van 16 hex-tekens en een
/// van de drie besluiten wordt geschreven.
#[tauri::command]
fn claude_antwoord(id: String, besluit: String) -> Result<(), String> {
    if id.len() != 16 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("ongeldig id".into());
    }
    if !matches!(besluit.as_str(), "toestaan" | "altijd" | "weigeren") {
        return Err("ongeldig besluit".into());
    }
    let home = std::env::var_os("HOME").ok_or_else(|| "HOME niet gezet".to_string())?;
    let map = PathBuf::from(home).join(".axe").join("claude-antwoorden");
    fs::create_dir_all(&map).map_err(|e| e.to_string())?;
    let tmp = map.join(format!("{id}.tmp"));
    fs::write(&tmp, format!("{{\"besluit\":\"{besluit}\"}}")).map_err(|e| e.to_string())?;
    fs::rename(&tmp, map.join(format!("{id}.json"))).map_err(|e| e.to_string())
}

/// Portal (18 nov): waar geworpen bestanden landen.
fn portal_map() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or_else(|| "HOME niet gezet".to_string())?;
    Ok(PathBuf::from(home).join("Downloads").join("AXE Portal"))
}

/// Alleen een kale bestandsnaam: geen mappen, geen verborgen bestand, niet te lang.
fn portal_veilige_naam(naam: &str) -> String {
    let schoon: String = naam
        .chars()
        .map(|c| if c == '/' || c == '\\' || c == ':' || c.is_control() { '_' } else { c })
        .collect();
    let schoon = schoon.trim().trim_start_matches('.').to_string();
    let schoon: String = schoon.chars().take(120).collect();
    if schoon.is_empty() { "portal-bestand".into() } else { schoon }
}

/// Een vrij pad: "foto.jpg", anders "foto (2).jpg", enzovoort.
fn portal_vrij_pad(map: &std::path::Path, naam: &str) -> PathBuf {
    let eerste = map.join(naam);
    if !eerste.exists() {
        return eerste;
    }
    let (stam, ext) = match naam.rfind('.') {
        Some(i) if i > 0 => (&naam[..i], &naam[i..]),
        _ => (naam, ""),
    };
    (2..1000)
        .map(|n| map.join(format!("{stam} ({n}){ext}")))
        .find(|p| !p.exists())
        .unwrap_or(eerste)
}

/// Portal: haal een geworpen bestand op via een kortlevende Supabase-link en
/// zet het in ~/Downloads/AXE Portal. De Mac downloadt zelf (curl), zodat 50 MB
/// niet als base64 door de webview hoeft. Geeft het pad terug.
#[tauri::command]
async fn portal_bewaar(url: String, naam: String) -> Result<String, String> {
    if !url.starts_with("https://") || !url.contains(".supabase.co/storage/v1/object/sign/axe-portal/") {
        return Err("alleen een getekende axe-portal-link".into());
    }
    let map = portal_map()?;
    fs::create_dir_all(&map).map_err(|e| e.to_string())?;
    let doel = portal_vrij_pad(&map, &portal_veilige_naam(&naam));
    let tmp = doel.with_extension("axe-portal-deel");
    let uit = tauri::async_runtime::spawn_blocking(move || {
        std::process::Command::new("/usr/bin/curl")
            .args(["-sSfL", "--max-time", "300", "-o"])
            .arg(&tmp)
            .arg(&url)
            .output()
            .map(|o| (o, tmp))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    let (o, tmp) = uit;
    if !o.status.success() {
        let _ = fs::remove_file(&tmp);
        return Err(format!("download mislukt: {}", String::from_utf8_lossy(&o.stderr).trim()));
    }
    fs::rename(&tmp, &doel).map_err(|e| e.to_string())?;
    Ok(doel.to_string_lossy().into_owned())
}

/// Portal: tekst van de iPhone op het klembord van deze Mac.
#[tauri::command]
fn portal_klembord(tekst: String) -> Result<(), String> {
    use std::io::Write;
    if tekst.len() > 1_000_000 {
        return Err("te lang".into());
    }
    let mut kind = std::process::Command::new("/usr/bin/pbcopy")
        .stdin(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    kind.stdin.as_mut().ok_or("geen stdin")?.write_all(tekst.as_bytes()).map_err(|e| e.to_string())?;
    kind.wait().map_err(|e| e.to_string())?;
    Ok(())
}

/// Portal: laat een geland bestand zien in Finder -- alleen binnen AXE Portal.
#[tauri::command]
fn portal_toon(pad: String) -> Result<(), String> {
    let map = portal_map()?;
    let p = PathBuf::from(&pad);
    let echt = p.canonicalize().map_err(|e| e.to_string())?;
    let map_echt = map.canonicalize().map_err(|e| e.to_string())?;
    if !echt.starts_with(&map_echt) {
        return Err("buiten AXE Portal".into());
    }
    std::process::Command::new("/usr/bin/open").arg("-R").arg(&echt).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod portal_tests {
    #[test]
    fn veilige_naam_en_vrij_pad() {
        assert_eq!(super::portal_veilige_naam("../../etc/passwd"), "_.._etc_passwd");
        assert_eq!(super::portal_veilige_naam(".verborgen"), "verborgen");
        assert_eq!(super::portal_veilige_naam("   "), "portal-bestand");
        let map = std::env::temp_dir().join(format!("axe-portal-test-{}", std::process::id()));
        std::fs::create_dir_all(&map).unwrap();
        std::fs::write(map.join("foto.jpg"), b"x").unwrap();
        assert_eq!(super::portal_vrij_pad(&map, "foto.jpg"), map.join("foto (2).jpg"));
        let _ = std::fs::remove_dir_all(&map);
    }
}

/// Pending route from the standalone axe-overlay notch (`~/.axe/overlay-open-route`).
/// Reads + deletes the file. Only `/northsea` and `/trading` are accepted.
#[tauri::command]
fn consume_overlay_open_route() -> Result<Option<String>, String> {
    let home = std::env::var_os("HOME").ok_or_else(|| "HOME niet gezet".to_string())?;
    let path = PathBuf::from(home).join(".axe").join("overlay-open-route");
    if !path.is_file() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("lees overlay-open-route: {e}"))?;
    let _ = fs::remove_file(&path);
    let route = raw.trim();
    match route {
        "/northsea" | "/trading" => Ok(Some(route.to_string())),
        _ => Ok(None),
    }
}

// ── De globale mic-sneltoets ────────────────────────────────────────────────
//
// Deze twee namen staan ook in src/domain/voice/sneltoets.ts. Verandert er hier
// één, dan moet die daar mee: Rust stuurt het event en de frontend luistert
// ernaar, en er is niets dat een verschil zou opmerken -- de sneltoets zou
// gewoon stil niets meer doen.
#[cfg(desktop)]
const SNELTOETS_ACCELERATOR: &str = "Alt+Space";
#[cfg(desktop)]
const SNELTOETS_EVENT: &str = "axe://sneltoets-mic";

// ⌃⌥Y: vanuit elke app naar wat op Luka wacht. Deze twee namen staan ook in
// src/domain/overlay/goedkeurSneltoets.ts; de frontend (useGoedkeurSneltoets)
// opent bij dit event de notch op de approvals-tab. Dezelfde afspraak als bij
// de mic hierboven: verandert er hier één, dan moet die daar mee.
#[cfg(desktop)]
const GOEDKEUR_SNELTOETS_ACCELERATOR: &str = "Control+Alt+KeyY";
#[cfg(desktop)]
const GOEDKEUR_SNELTOETS_EVENT: &str = "axe://sneltoets-goedkeuring";

/// Toont het venster na de sneltoets, zonder de focus af te pakken waar dat kan.
///
/// `show_main_window` hierboven zet er `set_focus()` bij, en daar is dat goed:
/// je hebt er zelf in de app om gevraagd. Bij een GLOBALE sneltoets is het
/// verkeerd. Je drukt hem juist terwijl je in een andere app zit -- vaak een die
/// in volledig scherm staat -- en op macOS klapt het hele beeld dan om naar een
/// ander Space. Voor een sneltoets die alleen de mic hoort te openen is dat het
/// tegenovergestelde van handig: je wilt praten TERWIJL je in die app bezig blijft.
///
/// Dus op macOS wel tonen, niet activeren. Op Windows en Linux bestaat die
/// Space-val niet, en is een venster dat niet vooraan komt juist onvindbaar --
/// daar dus wel `set_focus()`.
///
/// Wat hier bewust NIET gebeurt: `set_visible_on_all_workspaces(true)`. Dat zou
/// het venster ook over een app in volledig scherm heen laten verschijnen, maar
/// het is een blijvende verandering aan het venster, niet iets voor deze ene
/// druk. Staat er een app in volledig scherm voorop, dan blijft het venster dus
/// onzichtbaar tot je zelf terugwisselt -- de mic gaat wél gewoon open, want het
/// event hieronder gaat los van het venster.
#[cfg(desktop)]
fn toon_sneltoets_venster(app: &tauri::AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let _ = win.unminimize();
    let _ = win.show();
    #[cfg(not(target_os = "macos"))]
    let _ = win.set_focus();
}

/// Wisselt het native glas mee met de lichte of donkere stand.
///
/// Houdt het glas gelijk in beide standen.
///
/// De naam suggereert een wissel, en dat was ook de bedoeling: Sidebar met een
/// lichte appearance voor de lichte stand. Gemeten resultaat was bleek glas --
/// het bureaublad werd weer herkenbaar in plaats van tot vlekken vervaagd.
///
/// Het glas dat hier hoort is in allebei de standen hetzelfde: grijsblauw
/// matglas. Het verschil tussen licht en donker zit in wat er OP de plaat
/// ligt, niet in de plaat. Deze functie blijft bestaan omdat de app hem bij
/// elke standwissel aanroept en het materiaal daarna opnieuw moet aanhaken --
/// anders valt de vervaging weg zodra het venster van uitstraling verandert.
#[tauri::command]
fn zet_plaat_materiaal(window: tauri::Window, licht: bool) -> Result<(), String> {
    let look = if licht { "glass" } else { "black" };
    // Alleen het hoofdvenster mag ~/.axe/look schrijven én vibrancy zetten.
    // De notch-webview (axe-float-axe) laadt dezelfde bundle en riep dit aan
    // met DEFAULT_LOOK=glass: bestand werd glass terwijl HQ black was, en
    // HudWindow-vibrancy (rechthoek, radius 18) gaf donkere hoek-streepjes
    // onder de afgeronde CSS-balk.
    if window.label() != "main" {
        return Ok(());
    }
    {
        let look_path = std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".axe"));
        if let Some(dir) = look_path {
            let _ = fs::create_dir_all(&dir);
            let _ = fs::write(dir.join("look"), look);
        }
    }
    let _ = window.app_handle().emit("axe-look", LookState { look: look.to_string() });
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};

        // Hetzelfde glas in allebei de standen.
        //
        // Eerst probeerde ik het om te klappen: Sidebar met een lichte
        // appearance voor de lichte stand. Dat maakte het glas bleek -- je
        // keek er zowat doorheen en de bergen achter het venster waren weer
        // herkenbaar. Wat Luka wil is juist het grijsblauwe matglas dat de
        // donkere stand al heeft: je ziet DAT er iets achter zit, niet WAT.
        //
        // Dus geen wissel. Eén materiaal, en het verschil tussen licht en
        // donker zit in wat er OP de plaat ligt, niet in de plaat zelf. Dat is
        // ook precies wat axe-look.css er al over zegt: "de demo keert alleen
        // de plaat om, niet wat erop ligt."
        let _ = window.set_theme(Some(tauri::Theme::Dark));
        let materiaal = NSVisualEffectMaterial::HudWindow;
        let _ = licht;

        apply_vibrancy(&window, materiaal, Some(NSVisualEffectState::Active), Some(18.0))
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = licht;
    }
    Ok(())
}


/// De stand van de twee achtergronddiensten. Zie diensten.rs.
#[cfg(desktop)]
#[tauri::command]
fn diensten_stand() -> Vec<diensten::DienstStand> {
    diensten::stand()
}

#[cfg(desktop)]
#[tauri::command]
fn dienst_start(id: String) -> Result<String, String> {
    diensten::start_dienst(&id)
}

#[cfg(desktop)]
#[tauri::command]
fn dienst_stop(id: String) -> Result<String, String> {
    diensten::stop_dienst(&id)
}

#[cfg(desktop)]
#[tauri::command]
fn worker_dienst_stand(id: String) -> Result<launchd::LaunchdStand, String> {
    launchd::status(&id)
}

#[cfg(desktop)]
#[tauri::command]
fn worker_dienst_herstart(id: String) -> Result<String, String> {
    launchd::kickstart(&id)
}

/// Hoofdvenster tonen zonder de focus te pakken -- voor alles wat AXE uit
/// zichzelf doet (klap, wekwoord, een melding), niet voor een klik van Luka.
///
/// `show_main_window` hierboven doet `set_focus()`, en dat is in tao
/// `activateIgnoringOtherApps`: het toetsenbord springt naar AXE, waar je ook
/// zat. Op de Mac mini met het tweede scherm betekende dat: halverwege een
/// zin op dat scherm sta je ineens in AXE op het hoofdscherm (Luka, 6 nov).
/// Eerst opruimen wat stil kan; wie dan nog focus pakt, staat in focus.log.
/// Een gesleept bestand omzetten (notch, ronde 2). Zie omzetten.rs.
#[cfg(desktop)]
#[tauri::command]
fn bestand_omzetten(pad: String, naar: String) -> Result<String, String> {
    omzetten::zet_om(std::path::Path::new(&pad), &naar).map(|p| p.to_string_lossy().into_owned())
}

/// Een omgezet bestand laten zien in Finder. portal_toon mag alleen AXE
/// Portal, en een omzetting landt naast het origineel -- dus hier: alles
/// binnen je thuismap dat bestaat (alleen tonen, niets openen).
#[cfg(desktop)]
#[tauri::command]
fn toon_in_finder(pad: String) -> Result<(), String> {
    let home = std::env::var_os("HOME").ok_or("HOME niet gezet")?;
    let echt = PathBuf::from(&pad).canonicalize().map_err(|e| e.to_string())?;
    let thuis = PathBuf::from(home).canonicalize().map_err(|e| e.to_string())?;
    if !echt.starts_with(&thuis) && !echt.starts_with("/Volumes") {
        return Err("buiten je thuismap".into());
    }
    std::process::Command::new("/usr/bin/open").arg("-R").arg(&echt).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Zijbalk: wat er nu op het klembord staat (alleen tekst). De webview
/// beslist wat er in de geschiedenis mag (domain/overlay/zijbalk.ts weigert
/// alles dat op een sleutel lijkt); hier alleen lezen, met een plafond.
#[cfg(desktop)]
#[tauri::command]
async fn klembord_lees() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let o = std::process::Command::new("/usr/bin/pbpaste").output().map_err(|e| e.to_string())?;
        let mut tekst = String::from_utf8_lossy(&o.stdout).into_owned();
        if tekst.len() > 20_000 {
            tekst.truncate(0);
        }
        Ok(tekst)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Zijbalk: recent gebruikte bestanden in je thuismap (Spotlight, laatste
/// 3 dagen). Alleen lezen; openen gaat via toon_in_finder.
#[cfg(desktop)]
#[tauri::command]
async fn recente_bestanden() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let home = std::env::var("HOME").map_err(|_| "HOME niet gezet".to_string())?;
        let o = std::process::Command::new("/usr/bin/mdfind")
            .args([
                "-onlyin",
                &home,
                "kMDItemLastUsedDate >= $time.today(-3) && kMDItemContentTypeTree != public.folder && kMDItemContentTypeTree != com.apple.application",
            ])
            .output()
            .map_err(|e| e.to_string())?;
        let mut paden: Vec<(std::time::SystemTime, String)> = String::from_utf8_lossy(&o.stdout)
            .lines()
            .take(400)
            .filter_map(|p| {
                let t = std::fs::metadata(p).and_then(|m| m.accessed().or_else(|_| m.modified())).ok()?;
                Some((t, p.to_string()))
            })
            .collect();
        paden.sort_by(|a, b| b.0.cmp(&a.0));
        Ok(paden.into_iter().take(60).map(|(_, p)| p).collect::<Vec<_>>().join("\n"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Zijbalk: schermafbeelding van een gebied dat je zelf kiest (zoals
/// Cmd-Shift-4). Landt op het bureaublad; geeft het pad terug.
#[cfg(desktop)]
#[tauri::command]
async fn schermafbeelding() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let home = std::env::var("HOME").map_err(|_| "HOME niet gezet".to_string())?;
        let nu = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let pad = format!("{home}/Desktop/AXE-schermafbeelding-{nu}.png");
        let s = std::process::Command::new("/usr/sbin/screencapture")
            .args(["-i", "-x", &pad])
            .status()
            .map_err(|e| e.to_string())?;
        if !s.success() || !std::path::Path::new(&pad).exists() {
            return Err("geannuleerd".into());
        }
        Ok(pad)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Join-knop in de notch: een https-link openen in je gewone browser.
#[cfg(desktop)]
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    if !url.starts_with("https://") || url.len() > 2000 || url.chars().any(|c| c.is_whitespace()) {
        return Err("alleen een https-link".into());
    }
    std::process::Command::new("/usr/bin/open").arg(&url).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Notch ronde 3: wat er speelt (Spotify of Muziek). Zie notchknoppen.rs.
#[cfg(desktop)]
#[tauri::command]
async fn muziek_stand() -> Option<notchknoppen::Muziek> {
    tauri::async_runtime::spawn_blocking(notchknoppen::stand).await.ok().flatten()
}

#[cfg(desktop)]
#[tauri::command]
async fn muziek_knop(app: String, actie: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || notchknoppen::knop(&app, &actie)).await.map_err(|e| e.to_string())?
}

#[cfg(desktop)]
#[tauri::command]
async fn mac_geluid(volume: Option<u8>) -> Result<notchknoppen::Geluid, String> {
    tauri::async_runtime::spawn_blocking(move || match volume {
        Some(v) => notchknoppen::zet_volume(v),
        None => notchknoppen::geluid(),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Volume per app (2 dec): Spotify/Music hebben een eigen `sound volume`.
#[cfg(desktop)]
#[tauri::command]
async fn app_volumes() -> Vec<notchknoppen::AppVolume> {
    tauri::async_runtime::spawn_blocking(notchknoppen::app_volumes).await.unwrap_or_default()
}

#[cfg(desktop)]
#[tauri::command]
async fn zet_app_volume(app: String, volume: u8) -> Result<Vec<notchknoppen::AppVolume>, String> {
    tauri::async_runtime::spawn_blocking(move || notchknoppen::zet_app_volume(&app, volume)).await.map_err(|e| e.to_string())?
}

#[cfg(desktop)]
#[tauri::command]
async fn mac_schakelaars(woord: Option<String>) -> Result<notchknoppen::Schakelaars, String> {
    tauri::async_runtime::spawn_blocking(move || match woord {
        Some(w) => notchknoppen::schakel(&w),
        None => Ok(notchknoppen::schakelaars()),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(desktop)]
#[tauri::command]
async fn mac_knop(actie: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || notchknoppen::mac(&actie)).await.map_err(|e| e.to_string())?
}

/* De Alles-launcher (3 dec, Luka): zijn Mac-apps in AXE zelf. */
#[cfg(desktop)]
#[tauri::command]
async fn mac_apps() -> Vec<launcher::MacApp> {
    tauri::async_runtime::spawn_blocking(launcher::mac_apps).await.unwrap_or_default()
}

#[cfg(desktop)]
#[tauri::command]
async fn app_icoon(pad: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || launcher::app_icoon(&pad)).await.ok().flatten()
}

#[cfg(desktop)]
#[tauri::command]
async fn open_app(pad: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || launcher::open_app(&pad)).await.map_err(|e| e.to_string())?
}

/// Naar welke formaten dit bestand kan, voor de knopjes in de notch.
#[cfg(desktop)]
#[tauri::command]
fn omzet_doelen(pad: String) -> Vec<String> {
    omzetten::soort_van(std::path::Path::new(&pad))
        .map(|s| omzetten::doelen(s).iter().map(|d| d.to_string()).collect())
        .unwrap_or_default()
}

#[cfg(desktop)]
#[tauri::command]
fn toon_hoofdvenster_stil(app: tauri::AppHandle) {
    log_regel("focus.log", "aanroep=toon_hoofdvenster_stil");
    toon_sneltoets_venster(&app);
}

/// Schrijft één regel naar ~/.axe/focus.log als een AXE-venster de focus
/// krijgt. Geen gedrag, alleen bewijs: "hij pakt steeds het hoofdscherm" is
/// op de Mac mini niet na te spelen vanaf de iMac, en met dit log staat er
/// zwart op wit welk venster het was en wanneer. Blijft onder de 256 kB.
#[cfg(desktop)]
fn log_focus(label: &str) {
    log_regel("focus.log", &format!("focus {label} oorzaak={}", focus_oorzaak()));
}

/// Waarom kreeg AXE de focus? (20 nov, Mac mini: elke ~10 s, in reeksen.)
///
/// Het event dat macOS op dat moment verwerkt: een klik of toets van Luka op
/// AXE (`muis`/`toets`) is goed; `systeem` (Cmd-Tab, Dock) ook; alles anders
/// betekent dat AXE het zelf deed. `actief_was=nee` = AXE stond daarvoor niet
/// vooraan. Alleen lezen, geen gedrag.
#[cfg(target_os = "macos")]
fn focus_oorzaak() -> String {
    use cocoa::base::{id, nil};
    use objc::{class, msg_send, sel, sel_impl};
    unsafe {
        let app: id = msg_send![class!(NSApplication), sharedApplication];
        let ev: id = msg_send![app, currentEvent];
        let soort = if ev == nil {
            "geen".to_string()
        } else {
            let t: u64 = msg_send![ev, type];
            match t {
                1 | 3 | 25 => "muis".to_string(),      // left/right/other mouse down
                10 | 12 => "toets".to_string(),       // key down / flags changed
                13 => "systeem".to_string(),          // AppKitDefined (activatie, Cmd-Tab)
                14 => "systeem-sub".to_string(),      // SystemDefined
                15 => "app".to_string(),              // ApplicationDefined (eigen code)
                ander => format!("type{ander}"),
            }
        };
        let ws: id = msg_send![class!(NSWorkspace), sharedWorkspace];
        let voor: id = msg_send![ws, frontmostApplication];
        let naam = if voor == nil {
            "?".to_string()
        } else {
            let n: id = msg_send![voor, localizedName];
            if n == nil {
                "?".to_string()
            } else {
                let c: *const std::os::raw::c_char = msg_send![n, UTF8String];
                if c.is_null() { "?".to_string() } else { std::ffi::CStr::from_ptr(c).to_string_lossy().replace(' ', "_") }
            }
        };
        format!("{soort} vooraan={naam}")
    }
}

/// Het vangnet (20 nov, Luka: "it is getting pretty annoying").
///
/// Op de Mac mini kreeg een AXE-venster elke ~10 s de focus terwijl Luka op
/// zijn andere scherm typte. De precieze bron is nog niet gevonden (focus.log
/// zegt het na deze build), maar de regel is helder: AXE mag de focus alleen
/// hebben als Luka erom vroeg. Een klik of toets op AXE (muis/toets) of een
/// wissel via Cmd-Tab / het Dock (systeem) is Luka; al het andere is AXE zelf,
/// en dan krijgt de vorige app de focus meteen terug ([NSApp deactivate]).
/// Uit: `touch ~/.axe/focus-vangnet-uit`.
#[cfg(target_os = "macos")]
fn focus_teruggeven_als_niet_van_luka() {
    use cocoa::base::id;
    use objc::{class, msg_send, sel, sel_impl};
    if let Some(home) = std::env::var_os("HOME") {
        if PathBuf::from(home).join(".axe").join("focus-vangnet-uit").exists() {
            return;
        }
    }
    // 20 nov, focus.log Mac mini met oorzaak: de focus kwam tijdens muis-
    // bewegingen (type5/6/8/21) en als app-activatie ("systeem", type 13) --
    // dat laatste ziet er voor macOS hetzelfde uit als Cmd-Tab, dus het event
    // van dat moment zegt niet wie het wilde. Wat Luka fysiek deed wel: een
    // klik (op AXE of het Dock) of het loslaten van Cmd na Cmd-Tab, in de
    // laatste seconde. Alleen typen in een andere app telt niet.
    let sinds = |soort: u32| -> f64 { unsafe { CGEventSourceSecondsSinceLastEventType(1, soort) } };
    let klik = sinds(1).min(sinds(3)).min(sinds(25)); // left/right/other mouse down
    let cmd_tab = sinds(12); // flags changed (Cmd los na Cmd-Tab)
    // 20 nov middag, focus.log Mac mini: het hoofdvenster kreeg elke ~10 s de
    // focus en het vangnet liet een deel staan. Twee gaten:
    //  1. Een klik telde altijd -- ook een klik in een ándere app op het tweede
    //     scherm. Nu telt een klik alleen als de muis op een AXE-venster staat,
    //     of op het Dock / de menubalk (buiten visibleFrame).
    //  2. "flags changed" is ook Shift loslaten tijdens gewoon typen. Cmd-Tab
    //     activeert binnen ~0,1 s na het loslaten; 0,3 s laat typen er bijna
    //     nooit meer onder vallen.
    //
    // 21 nov, Luka: "hij plakt ineens die code niet meer in de terminal waar
    // ik wil inloggen". focus.log iMac: 'klik 1.2s, muis op AXE true' werd
    // teruggegeven -- dat wás zijn klik, AXE werd alleen iets later actief dan
    // een seconde. AXE bleef zichtbaar vooraan, maar ⌘V ging naar Chrome met
    // de inlogpagina. Twee gaten dicht:
    //  3. Wisselen tussen AXE's eigen vensters (notch → hoofdvenster) is geen
    //     activatie van buiten: een AXE-venster verloor net de focus. Dan niets
    //     doen.
    //  4. Een klik óp AXE telt tot 3 s. De muis-op-AXE-eis blijft, dus een klik
    //     in een andere app op het tweede scherm telt nog steeds niet.
    if ms_sinds(&AXE_VENSTER_BLUR_MS) < 500 {
        return;
    }
    let (op_axe, op_rand) = unsafe { muis_op_axe_of_rand() };
    let van_luka = (klik < 3.0 && (op_axe || op_rand)) || cmd_tab < 0.3;
    if !van_luka {
        unsafe {
            let app: id = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![app, deactivate];
        }
        log_regel("focus.log", &format!(
            "teruggegeven: niet van Luka (klik {klik:.1}s, cmd {cmd_tab:.1}s geleden, muis op AXE {op_axe}, op dock/menubalk {op_rand})"
        ));
    }
}

/// Wanneer een AXE-venster voor het laatst de focus verloor (ms sinds 1970).
#[cfg(desktop)]
static AXE_VENSTER_BLUR_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[cfg(desktop)]
fn nu_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(desktop)]
fn ms_sinds(t: &std::sync::atomic::AtomicU64) -> u64 {
    nu_ms().saturating_sub(t.load(std::sync::atomic::Ordering::Relaxed))
}

/// Staat de muis nu op een venster van AXE, of op het Dock / de menubalk?
#[cfg(target_os = "macos")]
unsafe fn muis_op_axe_of_rand() -> (bool, bool) {
    use cocoa::base::{id, nil};
    use cocoa::foundation::{NSPoint, NSRect};
    use objc::{class, msg_send, sel, sel_impl};
    let muis: NSPoint = msg_send![class!(NSEvent), mouseLocation];
    let nummer: isize = msg_send![class!(NSWindow), windowNumberAtPoint: muis belowWindowWithWindowNumber: 0isize];
    let app: id = msg_send![class!(NSApplication), sharedApplication];
    let eigen: id = msg_send![app, windowWithWindowNumber: nummer];
    let op_axe = eigen != nil;
    let mut op_rand = false;
    let schermen: id = msg_send![class!(NSScreen), screens];
    if schermen != nil {
        let n: usize = msg_send![schermen, count];
        for i in 0..n {
            let sch: id = msg_send![schermen, objectAtIndex: i];
            let f: NSRect = msg_send![sch, frame];
            let binnen = |r: NSRect| muis.x >= r.origin.x && muis.x <= r.origin.x + r.size.width
                && muis.y >= r.origin.y && muis.y <= r.origin.y + r.size.height;
            if binnen(f) {
                let v: NSRect = msg_send![sch, visibleFrame];
                op_rand = !binnen(v);
                break;
            }
        }
    }
    (op_axe, op_rand)
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(state_id: i32, event_type: u32) -> f64;
}

#[cfg(all(desktop, not(target_os = "macos")))]
fn focus_oorzaak() -> String {
    "onbekend".to_string()
}

/// Eén regel met tijdstempel in ~/.axe/<naam>, onder de 256 kB.
#[cfg(desktop)]
fn log_regel(naam: &str, regel: &str) {
    use std::io::Write;
    let Some(home) = std::env::var_os("HOME") else { return };
    let pad = PathBuf::from(home).join(".axe").join(naam);
    if fs::metadata(&pad).map(|m| m.len() > 256 * 1024).unwrap_or(false) {
        let _ = fs::rename(&pad, pad.with_extension("log.1"));
    }
    let nu = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&pad) {
        let _ = writeln!(f, "{nu} {regel}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // Eén generate_handler! kan niet half uit staan, en een tweede
    // .invoke_handler overschrijft de eerste in plaats van hem aan te vullen.
    // Dus twee lijsten achter een cfg: desktop kent de diensten en launchd,
    // een APK niet.
    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        zet_plaat_materiaal,
        get_axe_look,
        write_vault_file,
        read_vault_file,
        vault_path_exists,
        ensure_vault_dir,
        list_vault_files,
        show_main_window,
        lees_claude_live,
        git_wijzigingen,
        claude_antwoord,
        portal_bewaar,
        portal_klembord,
        portal_toon,
        bestand_omzetten,
        omzet_doelen,
        toon_in_finder,
        klembord_lees,
        recente_bestanden,
        schermafbeelding,
        open_link,
        muziek_stand,
        muziek_knop,
        mac_geluid,
        app_volumes,
        zet_app_volume,
        mac_knop,
        mac_apps,
        app_icoon,
        open_app,
        mac_schakelaars,
        toon_hoofdvenster_stil,
        consume_overlay_open_route,
        platform_info,
        systeem_idle_s,
        lopende_apps,
            dock_notch_frame,
        diensten_stand,
        dienst_start,
        dienst_stop,
        worker_dienst_stand,
        worker_dienst_herstart,
        gesture_lock::gesture_lock_load,
        gesture_lock::gesture_lock_save,
        gesture_lock::gesture_lock_clear,
        scherm_slot::scherm_op_slot,
        ontgrendelen::toegankelijkheid_toegestaan,
        ontgrendelen::wachtwoord_bewaren,
        ontgrendelen::wachtwoord_aanwezig,
        ontgrendelen::wachtwoord_wissen,
        ontgrendelen::ontgrendel_nu,
        ontgrendelen::gezicht_bewaren,
        ontgrendelen::gezicht_lezen,
        ontgrendelen::gezicht_wissen,
        webpagina::webpagina_toon,
        webpagina::webpagina_rechthoek,
        webpagina::webpagina_verberg,
        webpagina::webpagina_stap,
        widgets::widgets_stand,
        widgets::widget_plaats,
        widgets::widget_weg,
        widgets::widget_bovenop,
        widgets::widget_hoogte,
        widgets::widgets_uitlijnen,
        widgets::widget_sleept,
    ]);
    #[cfg(not(desktop))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        zet_plaat_materiaal,
        get_axe_look,
        write_vault_file,
        read_vault_file,
        vault_path_exists,
        ensure_vault_dir,
        list_vault_files,
        show_main_window,
        consume_overlay_open_route,
        platform_info,
            dock_notch_frame,
        gesture_lock::gesture_lock_load,
        gesture_lock::gesture_lock_save,
        gesture_lock::gesture_lock_clear,
    ]);

    // Systeemmeldingen. De bel in de app ziet alleen wie kijkt; een melding
    // van de bewaker of een cron die faalt moet ook binnenkomen als het venster
    // dicht of achter een ander programma zit. De webview beslist wat er
    // gemeld wordt (src/domain/systeemMelding.ts), deze plugin toont het.
    let builder = builder.plugin(tauri_plugin_notification::init());

    #[cfg(desktop)]
    let builder = builder.on_window_event(|window, event| {
        match event {
            WindowEvent::Focused(true) => {
                log_focus(window.label());
                #[cfg(target_os = "macos")]
                focus_teruggeven_als_niet_van_luka();
            }
            WindowEvent::Focused(false) => {
                AXE_VENSTER_BLUR_MS.store(nu_ms(), std::sync::atomic::Ordering::Relaxed);
            }
            _ => {}
        }
    });

    builder
        .plugin(gesture_lock::plugin())
        .setup(|app| {
            let handle = app.handle().clone();

            /* Zit het scherm op slot? (1 dec 2026)
               Een eigen draad die elke 1,5 s kijkt en alleen een verandering
               meldt. Zonder deze meting wist AXE nergens dat het scherm
               vergrendeld was, en dan kan "praten terwijl het op slot zit"
               geen grens kennen: de webview zou niet weten wanneer hij hoort
               te beperken. Zie scherm_slot.rs en domain/voice/opSlotBeleid.ts. */
            scherm_slot::start(app.handle().clone());

            // ── Waarom de vervaging hier zit en niet in CSS ──────────────
            //
            // Het venster is doorzichtig (transparent: true). Zonder deze
            // regel kijk je SCHERP naar je bureaublad -- een gat, geen glas.
            // De vervaging komt van NSVisualEffectView, die buiten de webview
            // ligt, dus CSS kan er niet bij: `backdrop-filter` vervaagt alleen
            // wat binnen de pagina achter een element ligt, en het bureaublad
            // hoort daar niet bij.
            //
            // HudWindow, en niet UnderPageBackground.
            //
            // Dat laatste is het donkerste standaardmateriaal, en het leek dus
            // de manier om "zwarter maar even doorzichtig" te krijgen. Dat was
            // fout: het is donkerder OMDAT het bijna dicht is. Bij macOS-
            // materialen zijn donkerte en doorzichtigheid niet te scheiden --
            // geprobeerd, en het venster was meteen ondoorzichtig.
            //
            // Zwarter maken gaat dus via de tint in axe-look.css, niet hier.
            //
            // De tint erboven komt uit axe-look.css, zodat de twee standen
            // alleen in kleur verschillen.
            #[cfg(target_os = "macos")]
            if let Some(win) = app.get_webview_window("main") {
                use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};
                // State::Active en niet None.
                //
                // None betekent FollowsWindowActiveState: macOS zet de vervaging
                // uit zodra het venster niet meer voorop staat, en dan valt de
                // plaat terug op één effen kleur. Dat is precies wat je ziet als
                // je naast de app klikt -- het glas verdwijnt en komt terug bij
                // het aanklikken. Voor een venster dat ALTIJD glas hoort te zijn
                // is dat verkeerd; Active houdt de vervaging aan ongeacht focus.
                let _ = apply_vibrancy(
                    &win,
                    NSVisualEffectMaterial::HudWindow,
                    Some(NSVisualEffectState::Active),
                    Some(18.0),
                );
            }

            // Tray en venster-verbergen bestaan alleen op desktop; op mobiel
            // is er geen tray en sluit je de app niet weg naar een balk.
            #[cfg(desktop)]
            {
            // Close (X) → hide window, keep process for clap + tray
            if let Some(win) = app.get_webview_window("main") {
                let win_h = win.clone();
                win.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = win_h.hide();
                    }
                });
            }

            // System tray: Show / Quit
            let show_i = MenuItem::with_id(app, "show", "Show AXE CORE", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &quit_i])?;

            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip("AXE CORE")
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                            let _ = win.unminimize();
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                })
                .build(app)?;
            }

            // ── Option+Space, overal ────────────────────────────────────
            //
            // useKeyboardShortcuts.ts hoort alleen wat er in ONS venster
            // gebeurt. Staat Mail of Chrome voorop, dan krijgt de webview de
            // toets nooit te zien; alleen het besturingssysteem kan hem daar
            // afvangen, en dat is precies wat deze plugin doet.
            //
            // Wat hier NIET gebeurt is beslissen of de mic start of stopt. Dat
            // is een schakelaar, en alleen de frontend weet of er al een gesprek
            // loopt (sneltoetsActie in src/domain/voice/sneltoets.ts). Rust zet
            // het venster klaar en stuurt één event; de rest gebeurt daar.
            #[cfg(desktop)]
            {
                use tauri::Emitter;
                use tauri_plugin_global_shortcut::{
                    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
                };

                // Option heet op Windows en Linux Alt, en in Tauri heet hij
                // overal Alt. Zelfde toets, andere naam op de kap.
                let mic_sneltoets = Shortcut::new(Some(Modifiers::ALT), Code::Space);
                // ⌃⌥Y: de goedkeuringen. Twee modifier-rijen tegelijk, want een
                // losse ⌃Y of ⌥Y is in terminals en editors al bezet.
                let goedkeur_sneltoets =
                    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyY);

                app.handle().plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(move |app, shortcut, event| {
                            // Alleen bij indrukken. Zonder deze regel vuurt
                            // dezelfde sneltoets twee keer -- ook bij loslaten --
                            // en zet de schakelaar zichzelf meteen weer terug,
                            // zodat je van de mic nooit meer dan een tik hoort.
                            if event.state() != ShortcutState::Pressed {
                                return;
                            }
                            if shortcut == &mic_sneltoets {
                                toon_sneltoets_venster(app);
                                let _ = app.emit(SNELTOETS_EVENT, SNELTOETS_ACCELERATOR);
                                return;
                            }
                            if shortcut == &goedkeur_sneltoets {
                                // Bewust géén toon_sneltoets_venster: die toont
                                // het hoofdvenster, en juist dat moet hier niet.
                                // De goedkeuringen zitten in de notch; de
                                // frontend (useGoedkeurSneltoets) opent die zelf,
                                // zonder focus te pakken.
                                let _ = app.emit(
                                    GOEDKEUR_SNELTOETS_EVENT,
                                    GOEDKEUR_SNELTOETS_ACCELERATOR,
                                );
                            }
                        })
                        .build(),
                )?;

                // Een bezette sneltoets mag de app niet tegenhouden. Option+Space
                // is op sommige Macs al van Spotlight of een ander programma; dan
                // werkt alles behalve deze ene weg naar de mic, en dat is beter
                // dan een app die niet opstart.
                if let Err(err) = app.global_shortcut().register(mic_sneltoets) {
                    eprintln!(
                        "AXE global shortcut ({SNELTOETS_ACCELERATOR}) not registered: {err}"
                    );
                }
                // Zelfde verhaal voor ⌃⌥Y: mislukt de registratie, dan werkt de
                // rest van de app gewoon en ontbreken alleen deze vier toetsen.
                if let Err(err) = app.global_shortcut().register(goedkeur_sneltoets) {
                    eprintln!(
                        "AXE global shortcut ({GOEDKEUR_SNELTOETS_ACCELERATOR}) not registered: {err}"
                    );
                }
            }

            // De shell-server en de lokale API meteen aanzetten, tenzij er al
            // iets op hun poort luistert. Dat scheelt twee terminalvensters die
            // je anders zelf open moet houden -- en die je per ongeluk sluit.
            #[cfg(desktop)]
            diensten::start_bij_opstarten();

            // Bureaubladwidgets terugzetten zoals ze stonden (widgets.rs).
            #[cfg(desktop)]
            widgets::herstel(app.handle());

            // AXE CORE Native is one runtime contract: opening the canonical app
            // also makes sure its registered background workers are actually
            // alive. Healthy workers are left untouched so in-flight work is
            // never interrupted; labels that live on the other Mac are ignored.
            #[cfg(desktop)]
            for worker in ["computer-worker", "browser-agent"] {
                if let Err(err) = launchd::ensure_running(worker) {
                    eprintln!("AXE worker startup warning ({worker}): {err}");
                }
            }

            let _ = handle;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            // Alles wat wij startten weer neerhalen. Zonder dit blijven npm en
            // uvicorn draaien nadat je de app hebt afgesloten, en dan is de
            // volgende bouw "address already in use" van een proces waarvan je
            // niet meer weet dat het bestaat.
            #[cfg(desktop)]
            if let tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit = event {
                diensten::stop_alles();
            }
            #[cfg(not(desktop))]
            let _ = event;
        });
}
