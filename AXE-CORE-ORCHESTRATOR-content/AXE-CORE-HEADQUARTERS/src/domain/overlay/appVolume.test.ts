/**
 * Volume per app (2 dec, onderdeel E): de logica zit in Rust
 * (notchknoppen.rs, met eigen unit-tests); hier bewijzen we de bedrading
 * door de bron te lezen — de suite draait zonder DOM, dus renderen zou
 * niets bewijzen (zelfde patroon als AxeOverlayNotch.leven.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..');
const lees = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('volume per app — bedrading', () => {
  it('de Rust-kant leest en zet het eigen sound volume van Spotify/Music', () => {
    const rs = lees('src-tauri/src/notchknoppen.rs');
    expect(rs).toContain('pub struct AppVolume');
    expect(rs).toContain('pub fn app_volumes()');
    expect(rs).toContain('pub fn zet_app_volume(app: &str, volume: u8)');
    expect(rs).toContain('sound volume as text');
    expect(rs).toContain('set sound volume to');
    /* De app-naam komt in een AppleScript-string terecht, dus dezelfde
       vaste lijst als bij de muziek-knoppen — nooit vrije invoer. */
    expect(rs).toContain('if !APPS.contains(&app)');
  });
  it('de Tauri-opdrachten bestaan én zijn geregistreerd', () => {
    const lib = lees('src-tauri/src/lib.rs');
    expect(lib).toContain('async fn app_volumes()');
    expect(lib).toContain('async fn zet_app_volume(app: String, volume: u8)');
    expect(lib).toContain('app_volumes,');
    expect(lib).toContain('zet_app_volume,');
  });
  it('de notch roept ze aan met een debounce zoals bij het systeemvolume', () => {
    const w = lees('src/presentation/components/overlay/NotchWidgets.tsx');
    expect(w).toContain("roep<AppVolume[]>('app_volumes')");
    expect(w).toContain("roep<AppVolume[]>('zet_app_volume'");
    expect(w).toContain('appVolumeTimer');
  });
  it('de rij heeft een eigen stijl in de overlay-CSS', () => {
    expect(lees('src/presentation/components/overlay/AxeOverlayNotch.css')).toContain('.axe-ov__appvolume-rij');
  });
});
