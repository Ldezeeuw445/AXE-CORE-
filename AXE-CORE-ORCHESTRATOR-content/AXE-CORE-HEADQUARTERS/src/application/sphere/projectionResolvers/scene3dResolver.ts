/**
 * scene3dResolver — application layer (1 dec, SPLINE-OPDRACHT punt 3).
 *
 * AXE toont een vaste 3D-scène ALLEEN als de vraag er echt om vraagt:
 * "laat de core in 3D zien", "laat de opstelling zien", "toon de studio",
 * "de wereldbol met de NorthSea-routes". Woorden als kaart/grafiek winnen
 * altijd — die vragen horen bij hun eigen resolver, en een scène die niet
 * bij de vraag hoort is erger dan geen scène.
 *
 * Zonder gepubliceerd Spline-adres (scene3d.SCENE3D_TABEL, url: null) geeft
 * de resolver null terug: dan blijft het bij een eerlijk chatantwoord in
 * plaats van een leeg of fout vak.
 */
import type { ProjectionPayload } from '@/domain/sphere/projectionTypes';
import { scene3dById, scene3dGepubliceerd } from '@/domain/sphere/scene3d';
import type { Scene3dDef } from '@/domain/sphere/scene3d';

function id(): string {
  return `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** Een verzoek om iets te zien, geen mededeling. */
const VRAAG_RE =
  /\b(laat(\s+\S+){0,6}\s+zien|toon|show(\s+me)?|projecteer|zet(\s+\S+){0,6}\s+in\s+het\s+vak|bekijk)\b/i;

const DRIED_RE = /\b(3\s*d|driedimensionaal)\b/i;

/** Expliciete andere projectie wint altijd — "laat de kaart/grafiek zien" is geen scènevraag. */
const ANDERE_PROJECTIE_RE = /\b(kaart|maps?|grafiek|charts?|candles?|koers|plot|plots)\b/i;

const STUDIO_RE = /\bstudio('s)?\b/i;
const FLEET_RE = /\b(opstelling|fleet|vloot)\b/i;
const FLEET_3D_RE = /\b(macs?|vps(?:'s|sen)?|servers?|infrastructuur)\b/i;
const GLOBE_RE = /\b(wereldbol|globe)\b/i;
const GLOBE_3D_RE = /\b(northsea|routes?|handelsroutes?)\b/i;
const CORE_RE = /\b(core|bol|orb|sphere)\b/i;

/** Welke vaste scène de vraag bedoelt; null = geen scènevraag. */
export function kiesScene3d(text: string): Scene3dDef['id'] | null {
  const t = text.trim();
  if (!VRAAG_RE.test(t)) return null;
  if (ANDERE_PROJECTIE_RE.test(t)) return null;

  // Scène-namen die op zichzelf al de vaste scène betekenen (geen "3d" nodig).
  if (STUDIO_RE.test(t)) return 'studio';
  if (FLEET_RE.test(t)) return 'fleet';
  if (GLOBE_RE.test(t)) return 'northsea-globe';

  // De rest alleen met een expliciet 3D-woord erbij.
  if (!DRIED_RE.test(t)) return null;
  if (FLEET_3D_RE.test(t)) return 'fleet';
  if (GLOBE_3D_RE.test(t)) return 'northsea-globe';
  if (CORE_RE.test(t)) return 'core';
  return null;
}

export function wantsScene3d(text: string): boolean {
  return kiesScene3d(text) != null;
}

/**
 * De projectie voor een scènevraag, of null als die scène nog niet
 * gepubliceerd is. Null is bewust géén fallback naar kaart of grafiek:
 * liever eerlijk "die scène staat nog niet klaar" dan iets anders tonen.
 */
export function resolveScene3d(text: string): ProjectionPayload | null {
  const keuze = kiesScene3d(text);
  if (!keuze) return null;
  const def = scene3dById(keuze);
  if (!scene3dGepubliceerd(def)) return null;
  return {
    id: id(),
    createdAt: Date.now(),
    mode: 'scene3d',
    title: def.titel,
    subtitle: def.omschrijving,
    mediaUrl: def.url,
    source: 'director',
  };
}
