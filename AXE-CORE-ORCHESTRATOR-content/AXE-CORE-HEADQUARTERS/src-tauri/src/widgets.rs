//! Bureaubladwidgets: kleine vensters die op het bureaublad liggen, ook als het
//! hoofdvenster dicht is.
//!
//! ## Waarom vensters van dit proces, en geen WidgetKit
//!
//! - **WidgetKit** vraagt een app-extensie met sandbox, een App Group en een
//!   echt ontwikkelaarscertificaat. Deze app is adhoc ondertekend; een adhoc
//!   widget-extensie verschijnt niet betrouwbaar in de widgetgalerij, en
//!   WidgetKit tekent alleen tijdlijn-snapshots (geen invoerveld, geen klik
//!   die iets doet). De signing verandert hier niet zonder Luka te vragen.
//! - **Een tweede proces** (dezelfde binary met `--widgets` onder launchd) zou
//!   ⌘Q overleven, maar deelt de Supabase-sessie en localStorage niet live met
//!   het hoofdproces. Twee processen die elk het inlogtoken verversen kunnen
//!   elkaar uitloggen. Dat risico is groter dan wat het oplost.
//! - **Dit proces** blijft al leven als het hoofdvenster dicht gaat: de X
//!   verbergt alleen (zie lib.rs, CloseRequested), de tray houdt het proces
//!   vast, en `com.axe.core` start de app bij het inloggen met `open -g`.
//!   De widgets lezen hun data rechtstreeks van de VPS-API (met de sleutel die
//!   in de build zit) en van MetaApi/Supabase via dezelfde sessie als de app,
//!   dus "hoofdvenster dicht" raakt geen enkele databron.
//!
//! Wat het NIET overleeft: Quit (⌘Q of tray → Quit). Dan zijn de widgets weg
//! tot de app weer opstart; ze komen terug op dezelfde plek, want wat er staat
//! en waar, staat in `bureaublad-widgets.json`.
//!
//! ## Materiaal en indeling (3 dec, Luka)
//!
//! "Hetzelfde mat zwart als de cards in AXE Core, even breed, netjes." Dus:
//! géén NSVisualEffectView achter een widget (dat gaf blauwig, doorschijnend
//! glas); de pagina tekent zelf `--axe-card-bg` (dekking 0.94/0.96) met de
//! hoek van `.axe-kaart`. Elke widget is BREEDTE punten breed. De hoogte meet
//! de pagina zelf (`widget_hoogte`), en `herschik` zet alles wat je niet zelf
//! versleept hebt in één kolom rechtsboven, met gelijke gaten ertussen.
//! Versleep je er één, dan blijft die waar jij hem zette; "Line up" in
//! Settings zet alles weer in de kolom.
//!
//! ## Bureaubladniveau
//!
//! Een widget hoort ONDER je gewone vensters te liggen en BOVEN de
//! bureaubladiconen, zoals een widget van macOS zelf. Dat is één niveau boven
//! kCGDesktopIconWindowLevel. Per widget kan "altijd bovenop" aan: dan gaat hij
//! naar het zwevende niveau (3), handig voor een P&L die je wil zien terwijl
//! je in een ander venster werkt.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// De vaste lijst, in de volgorde van de kolom. Een id buiten deze lijst opent
/// niets: het label en de URL van een venster komen nooit vrij uit de webview.
///
/// (id, beginhoogte) in punten. De beginhoogte is alleen een gok tot de pagina
/// zijn echte hoogte doorgeeft.
pub const CATALOGUS: &[(&str, f64)] = &[
    ("status", 230.0),
    ("aandacht", 260.0),
    ("abonnementen", 400.0),
    ("trading", 220.0),
    ("markten", 190.0),
    ("axon", 160.0),
];

/// Eén breedte voor allemaal: een kolom met rafelranden is geen kolom.
pub const BREEDTE: f64 = 340.0;
const GAT: f64 = 12.0;
const RAND: f64 = 24.0;
/// Onder de menubalk.
const BOVEN: f64 = 44.0;
const MIN_H: f64 = 72.0;
const MAX_H: f64 = 640.0;

fn begin_hoogte(id: &str) -> Option<f64> {
    CATALOGUS.iter().find(|(k, _)| *k == id).map(|(_, h)| *h)
}

fn label(id: &str) -> String {
    // "axe-*" valt onder de capability in tauri.conf.json, zodat het venster
    // mag slepen en zijn eigen commando's mag aanroepen.
    format!("axe-widget-{id}")
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Plek {
    /// Alleen gezet als Luka de widget zelf versleepte.
    pub x: Option<f64>,
    pub y: Option<f64>,
    #[serde(default)]
    pub bovenop: bool,
}

#[derive(Serialize, Deserialize, Default)]
struct Opslag {
    /// Alleen wat geplaatst is staat hier. Weghalen = de sleutel verdwijnt.
    geplaatst: BTreeMap<String, Plek>,
}

static OPSLAG: Mutex<Option<Opslag>> = Mutex::new(None);
/// Gemeten hoogtes, per widget. Niet bewaard: de pagina meet opnieuw bij start.
static HOOGTES: Mutex<BTreeMap<String, f64>> = Mutex::new(BTreeMap::new());
/// Wanneer WIJ een venster het laatst verzetten. Een Moved-event kort daarna is
/// van herschik en niet van Luka, en mag geen "zelf versleept" opslaan.
static ZELF_VERZET: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());
/// Wanneer Luka het laatst in de kop van een widget drukte. Alleen een
/// verplaatsing kort daarna is slepen. macOS verschuift vensters ook zelf --
/// bij slapende of losgekoppelde schermen, gemeten 3 dec: alle zes kwamen op
/// x=4..15 terecht en werden als "zelf versleept" bewaard.
static SLEEPT: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());
/// Eén herschik tegelijk: de zes pagina's melden hun hoogte door elkaar heen.
static HERSCHIK_SLOT: Mutex<()> = Mutex::new(());
static HERSTEL_GEPLAND: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn opslag_pad(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("bureaublad-widgets.json"))
}

fn met_opslag<T>(app: &AppHandle, f: impl FnOnce(&mut Opslag) -> T) -> T {
    let mut slot = OPSLAG.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_none() {
        let gelezen = opslag_pad(app)
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|s| serde_json::from_str::<Opslag>(&s).ok())
            .unwrap_or_default();
        *slot = Some(gelezen);
    }
    f(slot.as_mut().expect("zojuist gevuld"))
}

fn bewaar(app: &AppHandle) {
    let tekst = met_opslag(app, |o| serde_json::to_string_pretty(o).unwrap_or_default());
    if let Some(pad) = opslag_pad(app) {
        if let Some(map) = pad.parent() {
            let _ = std::fs::create_dir_all(map);
        }
        let _ = std::fs::write(pad, tekst);
    }
}

fn hoogte(id: &str) -> f64 {
    HOOGTES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(id)
        .copied()
        .or_else(|| begin_hoogte(id))
        .unwrap_or(200.0)
}

#[derive(Serialize)]
pub struct WidgetStand {
    id: String,
    geplaatst: bool,
    open: bool,
    bovenop: bool,
    /// Zelf versleept, dus buiten de kolom.
    versleept: bool,
}

/// Wat er staat, voor Settings. `open` is of het venster echt bestaat; dat kan
/// afwijken van `geplaatst` als het openen faalde, en dat moet zichtbaar zijn.
#[tauri::command]
pub fn widgets_stand(app: AppHandle) -> Vec<WidgetStand> {
    met_opslag(&app, |o| {
        CATALOGUS
            .iter()
            .map(|(id, _)| {
                let plek = o.geplaatst.get(*id);
                WidgetStand {
                    id: id.to_string(),
                    geplaatst: plek.is_some(),
                    open: app.get_webview_window(&label(id)).is_some(),
                    bovenop: plek.map(|p| p.bovenop).unwrap_or(false),
                    versleept: plek.map(|p| p.x.is_some()).unwrap_or(false),
                }
            })
            .collect()
    })
}

#[tauri::command]
pub async fn widget_plaats(app: AppHandle, id: String) -> Result<(), String> {
    begin_hoogte(&id).ok_or_else(|| format!("Onbekende widget: {id}"))?;
    met_opslag(&app, |o| {
        o.geplaatst.entry(id.clone()).or_default();
    });
    bewaar(&app);
    open_venster(&app, &id)?;
    herschik(&app);
    Ok(())
}

#[tauri::command]
pub async fn widget_weg(app: AppHandle, id: String) -> Result<(), String> {
    begin_hoogte(&id).ok_or_else(|| format!("Onbekende widget: {id}"))?;
    met_opslag(&app, |o| {
        o.geplaatst.remove(&id);
    });
    bewaar(&app);
    if let Some(win) = app.get_webview_window(&label(&id)) {
        win.destroy().map_err(|e| e.to_string())?;
    }
    // Het gat dat hij achterlaat dichtschuiven.
    herschik(&app);
    Ok(())
}

#[tauri::command]
pub async fn widget_bovenop(app: AppHandle, id: String, aan: bool) -> Result<(), String> {
    begin_hoogte(&id).ok_or_else(|| format!("Onbekende widget: {id}"))?;
    let geplaatst = met_opslag(&app, |o| {
        if let Some(p) = o.geplaatst.get_mut(&id) {
            p.bovenop = aan;
            true
        } else {
            false
        }
    });
    if !geplaatst {
        return Err("Plaats de widget eerst.".into());
    }
    bewaar(&app);
    if let Some(win) = app.get_webview_window(&label(&id)) {
        zet_niveau(&app, &win, aan);
    }
    Ok(())
}

/// De pagina meldt hoe hoog zijn inhoud is; het venster volgt, en de kolom
/// schuift mee. Zo heeft geen widget een lege onderkant.
#[tauri::command]
pub async fn widget_hoogte(app: AppHandle, id: String, hoogte: f64) -> Result<(), String> {
    begin_hoogte(&id).ok_or_else(|| format!("Onbekende widget: {id}"))?;
    if !hoogte.is_finite() {
        return Err("hoogte".into());
    }
    let h = hoogte.ceil().clamp(MIN_H, MAX_H);
    let oud = HOOGTES.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), h);
    if oud.map(|o| (o - h).abs() < 1.0).unwrap_or(false) {
        return Ok(());
    }
    herschik(&app);
    Ok(())
}

/// De pagina zegt: er wordt in de kop gedrukt, wat nu beweegt is slepen.
#[tauri::command]
pub fn widget_sleept(id: String) {
    if begin_hoogte(&id).is_some() {
        SLEEPT.lock().unwrap_or_else(|e| e.into_inner()).insert(id, Instant::now());
    }
}

/// Iets anders dan Luka verschoof een widget (scherm sliep, monitor weg):
/// even wachten tot macOS klaar is, dan alles terug op zijn plek.
fn herstel_later(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    if HERSTEL_GEPLAND.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        HERSTEL_GEPLAND.store(false, Ordering::SeqCst);
        herschik(&app);
    });
}

/// Alles weer in de kolom: vergeet waar widgets zelf naartoe gesleept zijn.
#[tauri::command]
pub async fn widgets_uitlijnen(app: AppHandle) -> Result<(), String> {
    met_opslag(&app, |o| {
        for p in o.geplaatst.values_mut() {
            p.x = None;
            p.y = None;
        }
    });
    bewaar(&app);
    herschik(&app);
    Ok(())
}

/// Bij het opstarten: alles wat geplaatst was weer neerzetten.
pub fn herstel(app: &AppHandle) {
    let ids: Vec<String> = met_opslag(app, |o| o.geplaatst.keys().cloned().collect());
    for id in ids {
        if begin_hoogte(&id).is_none() {
            continue;
        }
        if let Err(e) = open_venster(app, &id) {
            eprintln!("AXE widget {id} niet geopend: {e}");
        }
    }
    herschik(app);
}

fn scherm(app: &AppHandle) -> (f64, f64) {
    app.primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let s = m.scale_factor();
            (m.size().width as f64 / s, m.size().height as f64 / s)
        })
        .unwrap_or((1920.0, 1080.0))
}

/// De kolom: in de volgorde van CATALOGUS, rechtsboven, gelijke gaten. Een
/// widget die Luka zelf versleepte houdt zijn plek en krijgt alleen zijn
/// hoogte. Past de kolom niet meer, dan begint er links ernaast een tweede.
fn herschik(app: &AppHandle) {
    let _slot = HERSCHIK_SLOT.lock().unwrap_or_else(|e| e.into_inner());
    let (sw, sh) = scherm(app);
    let plekken: BTreeMap<String, Plek> = met_opslag(app, |o| o.geplaatst.clone());
    let mut x = sw - BREEDTE - RAND;
    let mut y = BOVEN;
    for (id, _) in CATALOGUS {
        let Some(plek) = plekken.get(*id) else { continue };
        let Some(win) = app.get_webview_window(&label(id)) else { continue };
        let h = hoogte(id);
        let _ = win.set_size(LogicalSize::new(BREEDTE, h));
        if let (Some(px), Some(py)) = (plek.x, plek.y) {
            // Zelf versleept: daar blijven.
            zet_plek(&win, id, px, py);
            continue;
        }
        if y > BOVEN && y + h > sh - RAND {
            y = BOVEN;
            x -= BREEDTE + GAT;
        }
        zet_plek(&win, id, x, y);
        y += h + GAT;
    }
}

fn zet_plek(win: &tauri::WebviewWindow, id: &str, x: f64, y: f64) {
    ZELF_VERZET
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id.to_string(), Instant::now());
    let _ = win.set_position(LogicalPosition::new(x, y));
}

fn open_venster(app: &AppHandle, id: &str) -> Result<(), String> {
    let lab = label(id);
    if let Some(win) = app.get_webview_window(&lab) {
        let _ = win.show();
        return Ok(());
    }
    let h = hoogte(id);
    let plek = met_opslag(app, |o| o.geplaatst.get(id).cloned().unwrap_or_default());
    let (sw, _) = scherm(app);
    let (x, y) = match (plek.x, plek.y) {
        (Some(x), Some(y)) => (x, y),
        // Tijdelijk; herschik zet hem meteen op zijn plek in de kolom.
        _ => (sw - BREEDTE - RAND, BOVEN),
    };

    // Geen vibrancy: de pagina tekent zelf het matzwart van .axe-kaart. Het
    // venster is alleen doorzichtig zodat de ronde hoeken rond blijven.
    let win = WebviewWindowBuilder::new(app, &lab, WebviewUrl::App(format!("widget.html?w={id}").into()))
        .title(format!("AXE widget · {id}"))
        .inner_size(BREEDTE, h)
        .position(x, y)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .focused(false)
        .build()
        .map_err(|e| e.to_string())?;
    ZELF_VERZET
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id.to_string(), Instant::now());

    // Verschuiven door Luka = onthouden, en dan staat hij buiten de kolom.
    // Logische punten, zodat een plek op elk scherm hetzelfde betekent.
    let app_h = app.clone();
    let id_h = id.to_string();
    let win_h = win.clone();
    win.on_window_event(move |ev| {
        if let WindowEvent::Moved(pos) = ev {
            let van_ons = ZELF_VERZET
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&id_h)
                .map(|t| t.elapsed() < Duration::from_millis(900))
                .unwrap_or(false);
            if van_ons {
                return;
            }
            let sleept = SLEEPT
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&id_h)
                .map(|t| t.elapsed() < Duration::from_secs(10))
                .unwrap_or(false);
            if !sleept {
                herstel_later(&app_h);
                return;
            }
            let schaal = win_h.scale_factor().unwrap_or(1.0);
            let (lx, ly) = (pos.x as f64 / schaal, pos.y as f64 / schaal);
            met_opslag(&app_h, |o| {
                if let Some(p) = o.geplaatst.get_mut(&id_h) {
                    p.x = Some(lx);
                    p.y = Some(ly);
                }
            });
            bewaar(&app_h);
        }
    });

    zet_niveau(app, &win, plek.bovenop);
    Ok(())
}

/// Bureaubladniveau of zwevend, plus: op elke Space, niet in Cmd-Tab of
/// Mission Control's stapel, en niet mee verborgen met ⌘H.
fn zet_niveau(app: &AppHandle, win: &tauri::WebviewWindow, bovenop: bool) {
    #[cfg(target_os = "macos")]
    {
        let win = win.clone();
        let _ = app.run_on_main_thread(move || {
            use cocoa::base::{id, NO};
            use objc::{msg_send, sel, sel_impl};
            let Ok(ptr) = win.ns_window() else { return };
            let ns: id = ptr as id;
            // kCGDesktopIconWindowLevel = INT_MIN + 45; één erboven ligt boven
            // de iconen en onder elk gewoon venster.
            const BUREAUBLAD: i64 = -2_147_483_603 + 1;
            const ZWEVEND: i64 = 3;
            // canJoinAllSpaces | stationary | ignoresCycle
            const GEDRAG: u64 = (1 << 0) | (1 << 4) | (1 << 6);
            unsafe {
                let _: () = msg_send![ns, setLevel: if bovenop { ZWEVEND } else { BUREAUBLAD }];
                let _: () = msg_send![ns, setCollectionBehavior: GEDRAG];
                let _: () = msg_send![ns, setCanHide: NO];
                let _: () = msg_send![ns, setHasShadow: NO];
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        let _ = win.set_always_on_top(bovenop);
    }
}
