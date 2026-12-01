//! Zit het scherm op slot?
//!
//! Luka, 1 dec 2026: op de Mac mini zit geen camera, dus gezichtsontgrendeling
//! lost daar niets op. Wat hij daar wil is tegen AXE kunnen praten terwijl het
//! scherm vergrendeld is. Daarvoor moet AXE eerst wéten dat het scherm op slot
//! zit, en dat wist hij nergens: in het hele project stond geen enkele
//! macOS-vergrendelingsmeting.
//!
//! ## Waarom pollen en niet een melding
//!
//! macOS stuurt `com.apple.screenIsLocked` via NSDistributedNotificationCenter.
//! Daarop luisteren vraagt een eigen Objective-C-klasse met een selector als
//! observer, of een block-callback -- tientallen regels onvertrouwde FFI.
//!
//! `CGSessionCopyCurrentDictionary()` beantwoordt dezelfde vraag in vijf
//! regels, en één seconde vertraging doet er voor praten niet toe. Minder
//! code is hier niet luiheid maar de hele afweging: dit bestand kan niet in
//! een Linux-container gecompileerd worden, en wat niet gecompileerd kan
//! worden moet klein genoeg zijn om na te lezen.
//!
//! ## Het geval dat telt
//!
//! Geeft de sessie geen antwoord (geen sessie, of een macOS dat de sleutel
//! niet kent), dan is het antwoord `None` en niet `false`. De webview maakt
//! daar `onbekend` van, en `onbekend` is iets anders dan `op slot`: geen
//! beperkingen, maar ook geen microfoon. Zie `domain/voice/opSlotBeleid.ts`.

/// De gebeurtenis die de webview opvangt.
///
/// Buiten macOS stuurt niets hem, dus daar is hij ongebruikt. Niet weglaten
/// achter een cfg: hij hoort bij de afspraak met de webview en staat naast de
/// test die zijn naam vastlegt. Zelfde patroon als in gesture_lock.rs.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const SCHERM_EVENT: &str = "axe-scherm-slot";

/// Hoe vaak we kijken. Een seconde vertraging merkt niemand in een gesprek;
/// vaker kijken kost alleen stroom.
#[cfg(target_os = "macos")]
const TIK_MS: u64 = 1500;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, serde::Serialize)]
pub struct SchermSlot {
    /// `None` = niet te bepalen. Niet `false`: zie de kop.
    pub op_slot: Option<bool>,
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGSessionCopyCurrentDictionary() -> cocoa::base::id;
}

/// Zit het scherm nu op slot? `None` als de sessie het niet zegt.
#[cfg(target_os = "macos")]
pub fn op_slot() -> Option<bool> {
    use cocoa::base::{id, nil};
    use cocoa::foundation::NSString;
    use objc::{msg_send, sel, sel_impl};

    unsafe {
        // "Copy" in de naam: wij bezitten het resultaat en moeten het vrijgeven.
        let dict: id = CGSessionCopyCurrentDictionary();
        if dict == nil {
            return None;
        }
        let sleutel: id = NSString::alloc(nil).init_str("CGSSessionScreenIsLocked");
        let waarde: id = msg_send![dict, objectForKey: sleutel];
        let uit = if waarde == nil {
            // De sleutel ontbreekt alleen als er niemand is ingelogd. Dat is
            // geen "niet op slot" -- daarom None en niet Some(false).
            None
        } else {
            let b: bool = msg_send![waarde, boolValue];
            Some(b)
        };
        let _: () = msg_send![sleutel, release];
        let _: () = msg_send![dict, release];
        uit
    }
}

#[cfg(not(target_os = "macos"))]
pub fn op_slot() -> Option<bool> {
    None
}

/// De stand opvragen vanuit de webview, voor bij het opstarten.
#[tauri::command]
pub fn scherm_op_slot() -> Option<bool> {
    op_slot()
}

/// Kijk elke tik, en meld alleen een verandering.
///
/// Alleen bij verandering: anders stuurt dit elke anderhalve seconde een
/// gebeurtenis die niets zegt, en dan staat de webview de hele dag werk te
/// doen voor nieuws dat er niet is.
#[cfg(target_os = "macos")]
pub fn start<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    use tauri::Emitter;
    std::thread::spawn(move || {
        let mut vorige: Option<Option<bool>> = None;
        loop {
            let nu = op_slot();
            if vorige.as_ref() != Some(&nu) {
                vorige = Some(nu);
                let _ = app.emit(SCHERM_EVENT, SchermSlot { op_slot: nu });
            }
            std::thread::sleep(std::time::Duration::from_millis(TIK_MS));
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub fn start<R: tauri::Runtime>(_app: tauri::AppHandle<R>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn geen_antwoord_is_niet_hetzelfde_als_niet_op_slot() {
        // Buiten macOS is er niets te meten. Dat moet None zijn en niet
        // Some(false): Some(false) zou "het scherm staat open" betekenen, en
        // dat weten we juist niet.
        #[cfg(not(target_os = "macos"))]
        assert_eq!(op_slot(), None);
    }

    #[test]
    fn de_gebeurtenisnaam_staat_vast() {
        // De webview luistert op deze letterlijke naam; hernoemen aan één
        // kant maakt de meting stil kapot.
        assert_eq!(SCHERM_EVENT, "axe-scherm-slot");
    }
}
