//! Notch ronde 3 (Luka 20 nov): muziek en Mac-knoppen in de notch.
//!
//! Alles via osascript, met vaste scripts: de webview kiest alleen een woord
//! uit een korte lijst, nooit zelf AppleScript. Een muziek-app wordt nooit
//! opgestart om te kijken wat er speelt (`is running` eerst).

use std::process::Command;

fn osa(script: &str) -> Result<String, String> {
    let uit = Command::new("/usr/bin/osascript").args(["-e", script]).output().map_err(|e| e.to_string())?;
    if uit.status.success() {
        Ok(String::from_utf8_lossy(&uit.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&uit.stderr).trim().chars().take(200).collect())
    }
}

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct Muziek {
    pub app: String,
    pub titel: String,
    pub artiest: String,
    pub speelt: bool,
}

const APPS: [&str; 2] = ["Spotify", "Music"];

/// Wat er speelt. Eerst de app die echt speelt, anders een gepauzeerde.
pub fn stand() -> Option<Muziek> {
    let mut gepauzeerd = None;
    for app in APPS {
        let script = format!(
            "if application \"{app}\" is running then\n\
             tell application \"{app}\"\n\
             if player state is stopped then return \"\"\n\
             return (player state as text) & \"\\t\" & (name of current track) & \"\\t\" & (artist of current track)\n\
             end tell\n\
             end if\n\
             return \"\""
        );
        let Ok(regel) = osa(&script) else { continue };
        if let Some(m) = lees(app, &regel) {
            if m.speelt {
                return Some(m);
            }
            gepauzeerd.get_or_insert(m);
        }
    }
    gepauzeerd
}

fn lees(app: &str, regel: &str) -> Option<Muziek> {
    let mut delen = regel.splitn(3, '\t');
    let toestand = delen.next()?.trim();
    let titel = delen.next()?.trim().to_string();
    if toestand.is_empty() || titel.is_empty() {
        return None;
    }
    Some(Muziek {
        app: app.to_string(),
        titel,
        artiest: delen.next().unwrap_or("").trim().to_string(),
        speelt: toestand == "playing",
    })
}

pub fn knop(app: &str, actie: &str) -> Result<(), String> {
    if !APPS.contains(&app) {
        return Err("onbekende app".into());
    }
    let opdracht = match actie {
        "playpause" => "playpause",
        "next" => "next track",
        "previous" => "previous track",
        _ => return Err("onbekende knop".into()),
    };
    osa(&format!("if application \"{app}\" is running then tell application \"{app}\" to {opdracht}")).map(|_| ())
}

#[derive(serde::Serialize, Debug)]
pub struct Geluid {
    pub volume: u8,
    pub stil: bool,
}

pub fn geluid() -> Result<Geluid, String> {
    let r = osa("set s to get volume settings\nreturn ((output volume of s) as text) & \",\" & ((output muted of s) as text)")?;
    let (v, m) = r.split_once(',').ok_or("onverwacht antwoord")?;
    Ok(Geluid { volume: v.trim().parse().unwrap_or(0), stil: m.trim() == "true" })
}

pub fn zet_volume(volume: u8) -> Result<Geluid, String> {
    osa(&format!("set volume output volume {} without output muted", volume.min(100)))?;
    geluid()
}

/* ── Volume per app (2 dec, Luka — onderdeel E van de notch-ronde) ─────────
   Echte per-app CoreAudio is een eigen audiodriver; wat Spotify en Music wél
   snappen is hun eigen `sound volume` via AppleScript. Alleen die twee, en
   alleen als ze draaien — een app opstarten om zijn volume te lezen is
   precies het overlast-gevoel dat dit moet wegnemen. */

#[derive(serde::Serialize, Debug, PartialEq, Clone)]
pub struct AppVolume {
    pub app: String,
    pub volume: u8,
}

/// De volumes van de muziek-apps die nu draaien (leeg als er geen draait).
pub fn app_volumes() -> Vec<AppVolume> {
    let mut uit = Vec::new();
    for app in APPS {
        let script = format!(
            "if application \"{app}\" is running then\n\
             tell application \"{app}\" to return (sound volume as text)\n\
             end if\n\
             return \"\""
        );
        let Ok(regel) = osa(&script) else { continue };
        if let Ok(volume) = regel.trim().parse::<u8>() {
            uit.push(AppVolume { app: app.to_string(), volume });
        }
    }
    uit
}

pub fn zet_app_volume(app: &str, volume: u8) -> Result<Vec<AppVolume>, String> {
    if !APPS.contains(&app) {
        return Err("onbekende app".into());
    }
    let v = volume.min(100);
    osa(&format!("if application \"{app}\" is running then tell application \"{app}\" to set sound volume to {v}"))?;
    Ok(app_volumes())
}

/// Mac-knoppen: alleen deze woorden.
pub fn mac(actie: &str) -> Result<(), String> {
    match actie {
        "mute" => osa("set volume output muted (not (output muted of (get volume settings)))").map(|_| ()),
        "scherm-uit" => Command::new("/usr/bin/pmset").arg("displaysleepnow").status().map(|_| ()).map_err(|e| e.to_string()),
        // Zijbalk (3 dec): helderheid. macOS regelt alleen ingebouwde en
        // Apple-schermen; de Mac mini hangt aan een LG-tv (HDMI, geen DDC) en
        // een Philips 258B6QU (wel DDC). Met m1ddc (brew install m1ddc, sinds
        // 4 dec op de Mac mini) gaat het per scherm via DDC — elk scherm dat
        // antwoordt, want m1ddc zonder nummer pakt scherm 1 (de LG) en faalt.
        // Antwoordt geen enkel scherm, dan de helderheidstoetsen (F1/F2).
        "helder-op" | "helder-neer" => {
            let op = actie == "helder-op";
            if ddc_helderheid(if op { "10" } else { "-10" }) {
                return Ok(());
            }
            osa(&format!("tell application \"System Events\" to key code {}", if op { 144 } else { 145 })).map(|_| ())
        }
        _ => Err("onbekende knop".into()),
    }
}


/// Helderheid via DDC op elk los scherm dat antwoordt. Waar als er minstens
/// één scherm meedeed. `m1ddc display list` geeft regels als
/// "[2] PHL 258B6QU (uuid)"; het nummer tussen de haken is wat `display` wil.
fn ddc_helderheid(stap: &str) -> bool {
    let Some(ddc) = ["/opt/homebrew/bin/m1ddc", "/usr/local/bin/m1ddc"]
        .into_iter()
        .find(|p| std::path::Path::new(p).exists())
    else {
        return false;
    };
    let Ok(lijst) = Command::new(ddc).args(["display", "list"]).output() else { return false };
    let nummers: Vec<String> = String::from_utf8_lossy(&lijst.stdout)
        .lines()
        .filter_map(|r| r.trim().strip_prefix('[')?.split(']').next().map(str::to_string))
        .filter(|n| n.chars().all(|c| c.is_ascii_digit()) && !n.is_empty())
        .collect();
    let mut gelukt = false;
    for n in nummers {
        let ok = Command::new(ddc)
            .args(["display", &n, "chg", "luminance", stap])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        gelukt |= ok;
    }
    gelukt
}


/* ── Schakelaars (20 nov): donker, bureaublad-iconen, wakker houden ──────
   Zelfde woorden en zelfde pid-bestand als infra/computer-worker/
   macSchakelaars.mjs, zodat de notch ziet wat de stem aanzette. */

#[derive(serde::Serialize, Debug)]
pub struct Schakelaars {
    pub donker: bool,
    pub iconen: bool,
    pub wakker: bool,
}

fn wakker_pid_pad() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".axe").join("wakker.pid"))
}

fn leeft(pid: u32) -> bool {
    Command::new("/bin/kill").args(["-0", &pid.to_string()]).status().map(|s| s.success()).unwrap_or(false)
}

fn wakker_pid() -> Option<u32> {
    let pid: u32 = std::fs::read_to_string(wakker_pid_pad()?).ok()?.trim().parse().ok()?;
    leeft(pid).then_some(pid)
}

fn lees_default(args: &[&str]) -> Option<String> {
    let uit = Command::new("/usr/bin/defaults").args(args).output().ok()?;
    uit.status.success().then(|| String::from_utf8_lossy(&uit.stdout).trim().to_string())
}

pub fn schakelaars() -> Schakelaars {
    Schakelaars {
        donker: lees_default(&["read", "-g", "AppleInterfaceStyle"]).as_deref() == Some("Dark"),
        iconen: !matches!(lees_default(&["read", "com.apple.finder", "CreateDesktop"]).as_deref(), Some("0") | Some("false")),
        wakker: wakker_pid().is_some(),
    }
}

pub fn schakel(woord: &str) -> Result<Schakelaars, String> {
    match woord {
        "donker" | "licht" => {
            osa(&format!(
                "tell application \"System Events\" to tell appearance preferences to set dark mode to {}",
                woord == "donker"
            ))?;
        }
        "iconen-weg" | "iconen-terug" => {
            let aan = if woord == "iconen-terug" { "true" } else { "false" };
            Command::new("/usr/bin/defaults")
                .args(["write", "com.apple.finder", "CreateDesktop", "-bool", aan])
                .status()
                .map_err(|e| e.to_string())?;
            let _ = Command::new("/usr/bin/killall").arg("Finder").status();
        }
        "wakker" => {
            if wakker_pid().is_none() {
                let kind = Command::new("/usr/bin/caffeinate")
                    .args(["-dis", "-t", "28800"])
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                    .map_err(|e| e.to_string())?;
                let pad = wakker_pid_pad().ok_or("HOME niet gezet")?;
                if let Some(map) = pad.parent() {
                    let _ = std::fs::create_dir_all(map);
                }
                std::fs::write(pad, kind.id().to_string()).map_err(|e| e.to_string())?;
            }
        }
        "slapen-mag" => {
            if let Some(pid) = wakker_pid() {
                let _ = Command::new("/bin/kill").arg(pid.to_string()).status();
            }
            if let Some(p) = wakker_pid_pad() {
                let _ = std::fs::remove_file(p);
            }
        }
        "scherm-uit" => mac("scherm-uit")?,
        _ => return Err("onbekende schakelaar".into()),
    }
    Ok(schakelaars())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leest_de_regel() {
        assert_eq!(
            lees("Spotify", "playing\tSong\tArtist"),
            Some(Muziek { app: "Spotify".into(), titel: "Song".into(), artiest: "Artist".into(), speelt: true })
        );
        assert_eq!(lees("Music", ""), None);
        assert!(!lees("Music", "paused\tX\t").unwrap().speelt);
    }

    #[test]
    fn alleen_bekende_woorden() {
        assert!(knop("Terminal", "playpause").is_err());
        assert!(knop("Music", "do shell script").is_err());
        assert!(mac("rm -rf").is_err());
        assert!(schakel("killall Dock").is_err());
        /* Ook het app-volume accepteert geen willekeurige app-naam: die
           komt rechtstreeks in een AppleScript-string terecht. */
        assert!(zet_app_volume("Terminal", 50).is_err());
        assert!(zet_app_volume("Music\" to do shell script \"x", 50).is_err());
    }
}
