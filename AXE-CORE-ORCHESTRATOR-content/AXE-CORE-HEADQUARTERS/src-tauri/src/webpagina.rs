//! De Browser-tab als echte WebKit, net als Safari (Luka, 2 dec: "dat de
//! browser gewoon hetzelfde werkt als bijvoorbeeld Safari").
//!
//! Tot nu toe was de Browser-tab een Chromium op de VPS (of een browser-host),
//! die als screenshots binnenkwam. Elke klik ging over het net, tekst typen was
//! traag, en inloggen gebeurde op een andere computer. Dit is een native
//! webview in het eigen AXE-venster: dezelfde WebKit als Safari, scrollen en
//! typen lokaal, en cookies die blijven staan na een herstart (de data-opslag
//! van de app, niet die van Safari zelf: je logt hier één keer in).
//!
//! Eén webview per AXE-venster (`webpagina-<venster>`). De pagina meet zelf
//! waar het vak staat en geeft die rechthoek door; Rust legt de webview daar
//! precies overheen. Wegnavigeren verbergt hem in plaats van hem te sluiten,
//! zodat terugkomen de pagina laat staan waar hij was.
//!
//! Een externe site krijgt geen IPC: het is geen lokale origin en er staat geen
//! `remote`-regel in de capabilities. Hij kan dus niets aanroepen van AXE.

use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewBuilder, WebviewUrl};

/// Event naar het venster dat de webview draagt: adres, titel, laden.
pub const PAGINA_EVENT: &str = "axe-webpagina";

/// Safari's eigen user agent. Sommige logins (Google) weigeren een "embedded"
/// WebKit; met de Safari-string ziet de site wat het ook is: WebKit op een Mac.
const SAFARI_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";

#[derive(Clone, serde::Serialize)]
struct PaginaMelding {
    venster: String,
    url: String,
    titel: Option<String>,
    laden: bool,
}

fn label_voor(venster: &str) -> String {
    format!("webpagina-{venster}")
}

/// Alleen http(s): geen file:, javascript: of tauri: in een vak dat het web toont.
fn web_url(ruw: &str) -> Result<Url, String> {
    let url = Url::parse(ruw.trim()).map_err(|e| format!("not a valid address ({e})"))?;
    match url.scheme() {
        "http" | "https" => Ok(url),
        s => Err(format!("only http(s) pages open in the browser, not {s}:")),
    }
}

/// Twee adressen tellen als gelijk als alleen een slash of #-anker verschilt.
/// Anders laadt elke melding van de pagina zelf hem opnieuw.
fn zelfde_pagina(a: &Url, b: &Url) -> bool {
    let schoon = |u: &Url| {
        let mut u = u.clone();
        u.set_fragment(None);
        u.as_str().trim_end_matches('/').to_string()
    };
    schoon(a) == schoon(b)
}

fn meld(app: &tauri::AppHandle, venster: &str, url: &Url, titel: Option<String>, laden: bool) {
    let _ = app.emit_to(
        venster,
        PAGINA_EVENT,
        PaginaMelding { venster: venster.to_string(), url: url.to_string(), titel, laden },
    );
}

/// Toon de webview in het vak (x, y, breedte, hoogte in CSS-pixels van het
/// venster) en ga naar `url` als hij daar nog niet is.
#[tauri::command]
pub fn webpagina_toon(
    app: tauri::AppHandle,
    window: tauri::Window,
    url: String,
    x: f64,
    y: f64,
    breedte: f64,
    hoogte: f64,
) -> Result<(), String> {
    let doel = web_url(&url)?;
    let venster = window.label().to_string();
    let label = label_voor(&venster);
    let pos = LogicalPosition::new(x.max(0.0), y.max(0.0));
    let maat = LogicalSize::new(breedte.max(1.0), hoogte.max(1.0));

    if let Some(wv) = app.get_webview(&label) {
        wv.set_position(pos).map_err(|e| e.to_string())?;
        wv.set_size(maat).map_err(|e| e.to_string())?;
        let nu = wv.url().ok();
        if nu.as_ref().map_or(true, |nu| !zelfde_pagina(nu, &doel)) {
            wv.navigate(doel).map_err(|e| e.to_string())?;
        }
        wv.show().map_err(|e| e.to_string())?;
        return Ok(());
    }

    let app_laden = app.clone();
    let venster_laden = venster.clone();
    let app_titel = app.clone();
    let venster_titel = venster.clone();
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(doel))
        .user_agent(SAFARI_UA)
        .on_page_load(move |_wv, p| {
            let laden = matches!(p.event(), PageLoadEvent::Started);
            meld(&app_laden, &venster_laden, p.url(), None, laden);
            // Een SPA zet zijn titel vaak pas na "Finished"; die komt dan via
            // on_document_title_changed. Hier alleen het adres.
        })
        .on_document_title_changed(move |wv, titel| {
            if let Ok(url) = wv.url() {
                meld(&app_titel, &venster_titel, &url, Some(titel), false);
            }
        })
        // target=_blank en window.open: in hetzelfde vak, zoals een tab in
        // Safari, in plaats van een los venster zonder adresbalk.
        .on_new_window({
            let app = app.clone();
            let label = label.clone();
            move |url, _| {
                if let Some(wv) = app.get_webview(&label) {
                    let _ = wv.navigate(url);
                }
                NewWindowResponse::Deny
            }
        });

    window.add_child(builder, pos, maat).map_err(|e| e.to_string())?;
    Ok(())
}

/// Alleen verplaatsen: het vak veranderde van maat (zijbalk, venster slepen).
#[tauri::command]
pub fn webpagina_rechthoek(
    app: tauri::AppHandle,
    window: tauri::Window,
    x: f64,
    y: f64,
    breedte: f64,
    hoogte: f64,
) -> Result<(), String> {
    let Some(wv) = app.get_webview(&label_voor(window.label())) else { return Ok(()) };
    wv.set_position(LogicalPosition::new(x.max(0.0), y.max(0.0))).map_err(|e| e.to_string())?;
    wv.set_size(LogicalSize::new(breedte.max(1.0), hoogte.max(1.0))).map_err(|e| e.to_string())
}

/// Weg uit beeld (andere tab, startpagina, een paneel erover). De pagina blijft
/// geladen.
#[tauri::command]
pub fn webpagina_verberg(app: tauri::AppHandle, window: tauri::Window) -> Result<(), String> {
    match app.get_webview(&label_voor(window.label())) {
        Some(wv) => wv.hide().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// Terug, vooruit of opnieuw laden: wat de knoppen in de kopbalk vragen.
#[tauri::command]
pub fn webpagina_stap(app: tauri::AppHandle, window: tauri::Window, stap: String) -> Result<(), String> {
    let Some(wv) = app.get_webview(&label_voor(window.label())) else {
        return Err("no page is open".into());
    };
    let js = match stap.as_str() {
        "terug" => "history.back()",
        "vooruit" => "history.forward()",
        "herlaad" => "location.reload()",
        s => return Err(format!("unknown step {s}")),
    };
    wv.eval(js).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alleen_web_adressen() {
        assert!(web_url("https://www.apple.com").is_ok());
        assert!(web_url(" http://localhost:8080/x ").is_ok());
        assert!(web_url("file:///etc/passwd").is_err());
        assert!(web_url("javascript:alert(1)").is_err());
        assert!(web_url("tauri://localhost").is_err());
    }

    #[test]
    fn slash_en_anker_tellen_niet() {
        let a = Url::parse("https://www.google.com/").unwrap();
        let b = Url::parse("https://www.google.com").unwrap();
        let c = Url::parse("https://www.google.com/#top").unwrap();
        let d = Url::parse("https://www.google.com/search?q=axe").unwrap();
        assert!(zelfde_pagina(&a, &b));
        assert!(zelfde_pagina(&a, &c));
        assert!(!zelfde_pagina(&a, &d));
    }
}
