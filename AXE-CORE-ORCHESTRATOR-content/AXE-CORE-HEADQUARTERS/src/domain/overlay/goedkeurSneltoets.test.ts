import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GOEDKEUR_SNELTOETS, GOEDKEUR_SNELTOETS_EVENT } from './goedkeurSneltoets';
import { ontleedSneltoets } from '@/domain/voice/sneltoets';

/**
 * ⌃⌥Y werkt alleen als vier bestanden elkaar vinden: het domein (dit
 * bestand), Rust (die de toets systeembreed afvangt), de hook in de schil
 * (die het event opvangt) en de notch (die opengaat). Deze suite draait
 * zonder DOM, dus de bedrading wordt bewezen door de bron te lezen — hetzelfde
 * patroon als vensterSchaduw.test.ts en petVenster.test.ts.
 */

const SRC = resolve(__dirname, '../..');
const ROOT = resolve(SRC, '..');

describe('goedkeurSneltoets — het contract met Rust', () => {
  it('de eventnaam staat vast, want lib.rs stuurt precies deze', () => {
    expect(GOEDKEUR_SNELTOETS_EVENT).toBe('axe://sneltoets-goedkeuring');
  });

  it('de accelerator is ontleedbaar en round-tript via de bestaande lezer', () => {
    // De lezer uit domain/voice/sneltoets is dezelfde vorm die Rust
    // registreert: 'Control+Alt+KeyY'. Geeft hij iets anders terug, dan
    // praten de twee kanten een andere taal.
    expect(ontleedSneltoets(GOEDKEUR_SNELTOETS)?.accelerator).toBe('Control+Alt+KeyY');
  });
});

describe('goedkeurSneltoets — de bedrading', () => {
  it('Rust registreert de toets en stuurt het event', () => {
    const rust = readFileSync(resolve(ROOT, 'src-tauri/src/lib.rs'), 'utf8');
    expect(rust).toContain('Code::KeyY');
    expect(rust).toContain('Modifiers::CONTROL | Modifiers::ALT');
    expect(rust).toContain('GOEDKEUR_SNELTOETS_EVENT');
    // Zonder dit filter vuurt hij ook bij het LOSLATEN, en dan opent de notch
    // twee keer per druk.
    expect(rust).toContain('ShortcutState::Pressed');
  });

  it('de schil luistert via de hook (het hoofdvenster leeft altijd)', () => {
    const schil = readFileSync(resolve(SRC, 'presentation/components/layout/AppShell.tsx'), 'utf8');
    expect(schil).toContain('useGoedkeurSneltoets');
    const hook = readFileSync(resolve(SRC, 'presentation/hooks/useGoedkeurSneltoets.ts'), 'utf8');
    expect(hook).toContain('GOEDKEUR_SNELTOETS_EVENT');
    expect(hook).toContain("openZwevend('axe')");
    expect(hook).toContain("'axe-notch:open', 'approvals'");
  });

  it('de toets keurt zelf nooit goed — hij brengt je er alleen heen', () => {
    const hook = readFileSync(resolve(SRC, 'presentation/hooks/useGoedkeurSneltoets.ts'), 'utf8');
    expect(hook).not.toContain('beslisApproval');
  });
});
