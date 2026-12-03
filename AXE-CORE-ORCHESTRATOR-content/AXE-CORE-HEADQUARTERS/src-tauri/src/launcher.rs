//! De Alles-launcher (3 dec, Luka): zijn Mac-apps in AXE, met het echte
//! icoon van elke app.
//!
//! Alleen lezen uit /Applications en ~/Applications en openen via
//! /usr/bin/open -- meer mag de launcher niet. Iconen gaan via plutil
//! (welke icns) en sips (icns -> png), gecacht in ~/.axe/iconen zodat
//! het één keer per app kost en niet per keer openen.

use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(serde::Serialize, Debug, PartialEq, Clone)]
pub struct MacApp {
    pub naam: String,
    pub pad: String,
}

fn scan_map(map: &Path, uit: &mut Vec<MacApp>) {
    let Ok(lijst) = std::fs::read_dir(map) else { return };
    for e in lijst.flatten() {
        let pad = e.path();
        /* Geen mappen in mappen (Utilities e.d.): de launcher toont wat Luka
           zelf ziet in Applications, niet elke hulp-app diep in een nest. */
        if pad.extension().is_some_and(|x| x == "app") {
            let naam = pad.file_stem().unwrap_or_default().to_string_lossy().to_string();
            if naam.starts_with('.') { continue; }
            uit.push(MacApp { naam, pad: pad.to_string_lossy().to_string() });
        }
    }
}

/// Alle apps in /Applications en ~/Applications, op naam gesorteerd.
pub fn mac_apps() -> Vec<MacApp> {
    let mut uit = Vec::new();
    scan_map(Path::new("/Applications"), &mut uit);
    if let Some(home) = std::env::var_os("HOME") {
        scan_map(&PathBuf::from(home).join("Applications"), &mut uit);
    }
    uit.sort_by(|a, b| a.naam.to_lowercase().cmp(&b.naam.to_lowercase()));
    uit.dedup_by(|a, b| a.naam == b.naam);
    uit
}

/// Alleen apps uit de twee echte Applications-mappen mogen geopend of
/// gelezen worden -- het pad komt als tekst over de brug en zou zonder deze
/// poort elke map op de Mac kunnen benoemen.
fn toegestaan(pad: &str) -> bool {
    if !pad.ends_with(".app") || pad.contains("..") {
        return false;
    }
    if pad.starts_with("/Applications/") {
        return true;
    }
    std::env::var_os("HOME")
        .map(|h| pad.starts_with(&format!("{}/Applications/", PathBuf::from(h).to_string_lossy())))
        .unwrap_or(false)
}

pub fn open_app(pad: &str) -> Result<(), String> {
    if !toegestaan(pad) {
        return Err("alleen apps uit Applications".into());
    }
    Command::new("/usr/bin/open").arg(pad).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

fn cache_map() -> Option<PathBuf> {
    let map = PathBuf::from(std::env::var_os("HOME")?).join(".axe").join("iconen");
    std::fs::create_dir_all(&map).ok()?;
    Some(map)
}

fn icns_pad(app: &Path) -> Option<PathBuf> {
    let plist = app.join("Contents/Info.plist");
    let naam = Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleIconFile", "raw", "-o", "-"])
        .arg(&plist)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())?;
    let bestand = if naam.ends_with(".icns") { naam } else { format!("{naam}.icns") };
    let pad = app.join("Contents/Resources").join(bestand);
    pad.exists().then_some(pad)
}

/// Het echte icoon van een app als png-datatekst (data-url), gecacht op
/// schijf. `None` als de app geen icoon heeft of sips faalt -- de pagina
/// toont dan een letter.
pub fn app_icoon(pad: &str) -> Option<String> {
    if !toegestaan(pad) {
        return None;
    }
    let app = Path::new(pad);
    /* Eén cache-naam per app-pad; verandert de app van icoon dan ververst
       de cache mee zodra de icns nieuwer is dan de png. */
    let sleutel = pad.replace('/', "_").replace(' ', "_");
    let cache = cache_map()?.join(format!("{sleutel}.png"));
    let icns = icns_pad(app)?;
    let vers = std::fs::metadata(&icns).and_then(|m| m.modified()).ok();
    let cache_vers = std::fs::metadata(&cache).and_then(|m| m.modified()).ok();
    let vers_uit_cache = cache_vers.is_some() && vers.is_some() && cache_vers >= vers;
    if !vers_uit_cache {
        let status = Command::new("/usr/bin/sips")
            .args(["-s", "format", "png", "-z", "128", "128"])
            .arg(&icns)
            .args(["--out"])
            .arg(&cache)
            .output()
            .ok()?;
        if !status.status.success() {
            return None;
        }
    }
    let bytes = std::fs::read(&cache).ok()?;
    Some(format!("data:image/png;base64,{}", naar_base64(&bytes)))
}

/* Klein eigen base64: een extra crate voor zestig regels standaardwerk is
   hier meer ballast dan waarde. */
const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn naar_base64(bytes: &[u8]) -> String {
    let mut uit = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for groep in bytes.chunks(3) {
        let b0 = groep[0] as u32;
        let b1 = groep.get(1).copied().unwrap_or(0) as u32;
        let b2 = groep.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        uit.push(B64[(n >> 18) as usize & 63] as char);
        uit.push(B64[(n >> 12) as usize & 63] as char);
        uit.push(if groep.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        uit.push(if groep.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    uit
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alleen_applications_mag() {
        assert!(toegestaan("/Applications/Safari.app"));
        assert!(!toegestaan("/Applications/Safari.app/../iets"));
        assert!(!toegestaan("/tmp/ kwaad.app"));
        assert!(!toegestaan("/usr/bin/open"));
        assert!(!toegestaan("/Applications/")); /* geen .app */
    }

    #[test]
    fn open_weigert_buiten_applications() {
        assert!(open_app("/etc/passwd").is_err());
        assert!(open_app("~/Applications/Kwaad.app").is_err()); /* geen tilde-expansie */
    }

    #[test]
    fn base64_volgt_de_standaard() {
        assert_eq!(naar_base64(b""), "");
        assert_eq!(naar_base64(b"f"), "Zg==");
        assert_eq!(naar_base64(b"fo"), "Zm8=");
        assert_eq!(naar_base64(b"foo"), "Zm9v");
        assert_eq!(naar_base64(b"foob"), "Zm9vYg==");
    }
}
