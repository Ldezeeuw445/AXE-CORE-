//! Het inlogwachtwoord bewaren, en de Mac ermee ontgrendelen.
//!
//! Luka, 1 dec 2026: face unlock op de iMac, zoals Glance. Dat werkt daar zo,
//! en het is goed om te weten wat het echt is: macOS heeft geen API waarmee
//! een andere app je gezicht als sleutel mag gebruiken. Touch ID en Apple
//! Watch zijn de enige officiële wegen. Wat Glance doet -- en wat hier staat
//! -- is je wachtwoord bewaren en het voor je intypen zodra het gezicht
//! klopt. Hun eigen instellingenscherm zegt het ook: Accessibility is "the
//! same permission glance uses to type your password".
//!
//! Luka heeft die afweging gemaakt en ja gezegd. Deze module is dus geen
//! vraag meer, maar hij is wel zo gebouwd dat de schade beperkt blijft als er
//! íets misgaat.
//!
//! ## Drie grenzen, en waarom ze er zitten
//!
//! **1. Alleen als het scherm écht op slot zit.** `ontgrendel_nu` weigert
//! tenzij `scherm_slot::op_slot()` zegt dat het scherm vergrendeld is. Dat is
//! de belangrijkste regel in dit bestand. Zonder die regel zou een fout in de
//! webview -- of een kwaadaardige pagina erin -- het wachtwoord kunnen laten
//! typen in een geopend document, een chatvenster of een terminal, in platte
//! tekst, op het scherm. Mét die regel kan het wachtwoord alleen ooit op het
//! inlogvenster terechtkomen, want dat is het enige dat er dan is.
//!
//! **2. Alleen met Accessibility.** Zonder dat recht komt een CGEvent niet bij
//! het inlogvenster. Dat controleren we vooraf, zodat de fout "je moet AXE
//! aanvinken in Systeeminstellingen" is en niet een stille mislukking.
//!
//! **3. Niet vaker dan eens per paar seconden.** Een lus die blijft proberen
//! typt je wachtwoord tientallen keren per minuut in het inlogvenster, en dan
//! loopt het aantal foute pogingen op bij een gezicht dat net niet matcht.
//!
//! ## Wat deze module NIET doet
//!
//! Geen gezichtsherkenning. Die hoort niet hier: het wachtwoord hoort op zo
//! weinig mogelijk plekken langs te komen, en een model dat beslist of jij het
//! bent hoort geen toegang tot het geheim te hebben. De webview beslist, deze
//! module voert alleen uit -- en controleert zelf de drie grenzen hierboven,
//! zodat ze niet afhangen van wie belt.

/// Waar het wachtwoord in de Keychain staat.
///
/// Expres een leesbare naam: je kunt hem opzoeken in Keychain Access en met
/// de hand weggooien. Een geheim dat je niet kunt terugvinden kun je ook niet
/// intrekken.
#[cfg(target_os = "macos")]
const DIENST: &str = "AXE CORE — macOS login";
#[cfg(target_os = "macos")]
const REKENING: &str = "login-wachtwoord";

/// De gezichtsinschrijving: een paar embeddings van Luka's gezicht.
///
/// Ook in de Keychain, en met opzet niet in een instelling: instellingen
/// synchroniseren naar Supabase, en dan staat biometrie van Luka in een
/// database waar hij hem nooit heeft neergezet. Niet in localStorage
/// evenmin -- dat is een bestand in het profiel dat elke app kan lezen die
/// als hij draait.
///
/// Anders dan het wachtwoord MOET dit terugleesbaar zijn: vergelijken kan
/// niet zonder. Dat is ook minder erg -- met een embedding kom je nergens
/// binnen tenzij je ook de vergelijker bestuurt. Het blijft biometrie, dus
/// het staat achter dezelfde deur.
#[cfg(target_os = "macos")]
const GEZICHT_REKENING: &str = "gezicht-inschrijving";

/// Een inschrijving is vijf embeddings van 128 getallen plus wat omhulsel.
/// Ruim boven wat dat kost, en ruim onder wat een Keychain-item hoort te zijn.
#[cfg(target_os = "macos")]
const GEZICHT_MAX_BYTES: usize = 128 * 1024;

/// Minimale tijd tussen twee pogingen.
#[cfg(target_os = "macos")]
const RUST_MS: u128 = 3000;

#[cfg(target_os = "macos")]
static LAATSTE_POGING: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

/// Mag AXE toetsaanslagen sturen? (Systeeminstellingen → Privacy →
/// Toegankelijkheid.) Zonder dit komt er niets bij het inlogvenster.
#[tauri::command]
pub fn toegankelijkheid_toegestaan() -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { AXIsProcessTrusted() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Het wachtwoord opslaan. Overschrijft een bestaand item.
#[tauri::command]
pub fn wachtwoord_bewaren(wachtwoord: String) -> Result<(), String> {
    if wachtwoord.is_empty() {
        return Err("Leeg wachtwoord".into());
    }
    #[cfg(target_os = "macos")]
    {
        let uit = security_framework::passwords::set_generic_password(
            DIENST,
            REKENING,
            wachtwoord.as_bytes(),
        )
        .map_err(|e| e.to_string());
        // De String is van ons; overschrijven voordat hij vrijkomt. Dit is
        // geen garantie (de webview had hem ook, en Rust mag kopieren), maar
        // het laat niet nodeloos een kopie in ons eigen geheugen staan.
        let mut w = wachtwoord;
        unsafe { w.as_bytes_mut().fill(0) };
        drop(w);
        uit
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = wachtwoord;
        Err("Alleen op macOS".into())
    }
}

/// Staat er een wachtwoord? Geeft nooit het wachtwoord zelf terug.
#[tauri::command]
pub fn wachtwoord_aanwezig() -> bool {
    #[cfg(target_os = "macos")]
    {
        match security_framework::passwords::get_generic_password(DIENST, REKENING) {
            Ok(mut b) => {
                let leeg = b.is_empty();
                b.fill(0);
                !leeg
            }
            Err(_) => false,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Het wachtwoord weggooien.
#[tauri::command]
pub fn wachtwoord_wissen() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        match security_framework::passwords::delete_generic_password(DIENST, REKENING) {
            Ok(()) => Ok(()),
            // Er stond niets: dan is het doel al bereikt. Een fout teruggeven
            // zou Luka laten denken dat zijn wachtwoord er nog staat.
            Err(e) if e.code() == -25300 => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Alleen op macOS".into())
    }
}

/// De gezichtsinschrijving opslaan (JSON uit de webview).
#[tauri::command]
pub fn gezicht_bewaren(inschrijving: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if inschrijving.is_empty() {
            return Err("Lege inschrijving".into());
        }
        if inschrijving.len() > GEZICHT_MAX_BYTES {
            // Niet omdat de Keychain het niet aankan, maar omdat iets van
            // deze omvang geen inschrijving meer is en we niet willen raden
            // wat het dan wel is.
            return Err("Inschrijving is te groot".into());
        }
        security_framework::passwords::set_generic_password(
            DIENST,
            GEZICHT_REKENING,
            inschrijving.as_bytes(),
        )
        .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = inschrijving;
        Err("Alleen op macOS".into())
    }
}

/// De inschrijving teruglezen. `None` als er geen is.
#[tauri::command]
pub fn gezicht_lezen() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let bytes =
            security_framework::passwords::get_generic_password(DIENST, GEZICHT_REKENING).ok()?;
        String::from_utf8(bytes).ok()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// De inschrijving weggooien.
#[tauri::command]
pub fn gezicht_wissen() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        match security_framework::passwords::delete_generic_password(DIENST, GEZICHT_REKENING) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == -25300 => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Alleen op macOS".into())
    }
}

/// Nu ontgrendelen: het bewaarde wachtwoord typen en Enter.
///
/// De drie grenzen uit de kop worden hier gecontroleerd, in deze volgorde,
/// en niet door de aanroeper.
#[tauri::command]
pub fn ontgrendel_nu() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use core_graphics::event::{CGEvent, CGEventTapLocation};
        use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
        use std::sync::atomic::Ordering;

        // Grens 1: alleen op een vergrendeld scherm. Dit is de regel die
        // voorkomt dat het wachtwoord ooit ergens anders terechtkomt.
        match crate::scherm_slot::op_slot() {
            Some(true) => {}
            Some(false) => return Err("Het scherm staat niet op slot".into()),
            None => return Err("Kan niet vaststellen of het scherm op slot zit".into()),
        }

        // Grens 2: zonder Accessibility komt er niets aan.
        if !unsafe { AXIsProcessTrusted() } {
            return Err("AXE mag geen toetsaanslagen sturen — zet AXE CORE aan onder Privacy & Security → Accessibility".into());
        }

        // Grens 3: niet blijven proberen.
        let nu = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let vorige = LAATSTE_POGING.load(Ordering::Relaxed) as u128;
        if vorige != 0 && nu.saturating_sub(vorige) < RUST_MS {
            return Err("Net geprobeerd — even wachten".into());
        }
        LAATSTE_POGING.store(nu as u64, Ordering::Relaxed);

        let mut geheim = security_framework::passwords::get_generic_password(DIENST, REKENING)
            .map_err(|_| "Geen wachtwoord bewaard".to_string())?;
        let uit = (|| -> Result<(), String> {
            let tekst =
                std::str::from_utf8(&geheim).map_err(|_| "Bewaard wachtwoord is geen tekst")?;
            let bron = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
                .map_err(|_| "Geen toetsenbordbron")?;
            let typen = CGEvent::new_keyboard_event(bron.clone(), 0, true)
                .map_err(|_| "Geen toetsgebeurtenis")?;
            typen.set_string(tekst);
            typen.post(CGEventTapLocation::HID);
            // Return, keycode 36.
            CGEvent::new_keyboard_event(bron.clone(), 36, true)
                .map_err(|_| "Geen Enter")?
                .post(CGEventTapLocation::HID);
            CGEvent::new_keyboard_event(bron, 36, false)
                .map_err(|_| "Geen Enter")?
                .post(CGEventTapLocation::HID);
            Ok(())
        })();
        geheim.fill(0);
        uit
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Alleen op macOS".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buiten_macos_ontgrendelt_niets() {
        #[cfg(not(target_os = "macos"))]
        {
            assert!(ontgrendel_nu().is_err());
            assert!(!wachtwoord_aanwezig());
            assert!(!toegankelijkheid_toegestaan());
        }
    }

    #[test]
    fn een_leeg_wachtwoord_wordt_geweigerd() {
        // Op elk platform: een lege string opslaan zou "er staat een
        // wachtwoord" opleveren dat nooit werkt, en dan zoekt Luka de fout
        // bij zijn gezicht.
        assert!(wachtwoord_bewaren(String::new()).is_err());
    }
}
