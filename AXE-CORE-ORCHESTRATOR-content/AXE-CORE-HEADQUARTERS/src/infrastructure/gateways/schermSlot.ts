/**
 * Weet AXE of het scherm op slot zit?
 *
 * De meting zelf staat in Rust (`src-tauri/src/scherm_slot.rs`): een draad die
 * elke 1,5 s `CGSessionCopyCurrentDictionary()` leest en alleen een
 * verandering meldt. Dit bestand is de oorkant: het houdt de laatste stand
 * vast zodat de stemlaag hem kan opvragen zonder zelf iets van Tauri te weten.
 *
 * ## Waarom de beginstand `onbekend` is en niet `op-slot`
 *
 * Het ligt voor de hand om bij twijfel "op slot" aan te nemen -- dat klinkt
 * als de veilige kant. Hier is het dat niet. De beperkingen van
 * `opSlotBeleid` zetten AXE's hele gereedschapsregister uit; zou de beginstand
 * `op-slot` zijn, dan weigert AXE alles op elke machine waar deze meting niet
 * draait (een oudere build, Linux, een Tauri-versie zonder het commando), en
 * dat ziet eruit als "AXE is stuk" in plaats van als een grens.
 *
 * `onbekend` doet geen van beide: geen beperkingen, en ook geen microfoon.
 * Pas als macOS iets gemeld heeft gaat er iets veranderen.
 *
 * Daarom vangt dit bestand elke fout stil op. Een ontbrekend commando is geen
 * storing die je moet melden -- het betekent alleen dat we het niet weten, en
 * dat is een geldige stand.
 */
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { BEGINSTAND, standVan, type SchermStand } from '@/domain/voice/opSlotBeleid';

/** De gebeurtenisnaam, letterlijk gelijk aan SCHERM_EVENT in scherm_slot.rs. */
export const SCHERM_EVENT = 'axe-scherm-slot';

let stand: SchermStand = BEGINSTAND;
let gestart = false;

type Luisteraar = (s: SchermStand) => void;
const luisteraars = new Set<Luisteraar>();

/** De laatst gemeten stand. `onbekend` tot macOS iets zegt. */
export function schermStand(): SchermStand {
  return stand;
}

function zet(nieuw: SchermStand): void {
  if (nieuw === stand) return;
  stand = nieuw;
  for (const f of luisteraars) {
    try {
      f(nieuw);
    } catch {
      /* een luisteraar die struikelt mag de rest niet meenemen */
    }
  }
}

/** Meeluisteren met veranderingen. Geeft een opzegger terug. */
export function opSchermStand(f: Luisteraar): () => void {
  luisteraars.add(f);
  return () => luisteraars.delete(f);
}

/**
 * Begin te meten. Veilig om meer dan eens aan te roepen.
 *
 * Eerst één keer vragen (bij het opstarten kan het scherm al op slot zitten,
 * en dan is er geen verandering meer om op te wachten), daarna meeluisteren.
 */
export async function startSchermSlot(): Promise<void> {
  if (gestart || !isTauriRuntime()) return;
  gestart = true;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const nu = await invoke<boolean | null>('scherm_op_slot');
    // `null` van de Rust-kant betekent "niet te bepalen": dan blijft het
    // onbekend, en maakt standVan() er juist géén 'op-slot' van.
    if (nu !== null && nu !== undefined) zet(standVan(nu));
  } catch {
    /* oudere build zonder dit commando: dan blijft het onbekend */
  }
  try {
    const { listen } = await import('@tauri-apps/api/event');
    await listen<{ op_slot: boolean | null }>(SCHERM_EVENT, (e) => {
      const v = e.payload?.op_slot;
      if (v === null || v === undefined) return; // niets gemeten: stand laten staan
      zet(standVan(v));
    });
  } catch {
    /* geen gebeurtenissen: dan blijft het bij wat we één keer vroegen */
  }
}
