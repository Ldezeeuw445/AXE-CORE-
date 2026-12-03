/**
 * De drie NorthSea-kennisbestanden. Zelfde inhoud als brain/facts.md,
 * brain/voice-me.md en brain/voice-brand.md. De kluis zaait ze onder
 * AXE/Memory/NorthSea/. Niets hier is een bevestigd feit — Luka vult in.
 */
import { FEITEN_TEKST } from './zaadFeitenTekst';
import { STEM_MIJ_TEKST, STEM_MERK_TEKST } from './zaadStemTekst';

export const FEITEN_PAD = 'AXE/Memory/NorthSea/facts.md';
export const STEM_MIJ_PAD = 'AXE/Memory/NorthSea/voice-me.md';
export const STEM_MERK_PAD = 'AXE/Memory/NorthSea/voice-brand.md';

export { FEITEN_TEKST, STEM_MIJ_TEKST, STEM_MERK_TEKST };

export const KENNIS_ZADEN = [
  { path: FEITEN_PAD, title: 'NorthSea facts', content: FEITEN_TEKST, tags: ['memory', 'northsea', 'facts'] },
  { path: STEM_MIJ_PAD, title: 'Luka voice', content: STEM_MIJ_TEKST, tags: ['memory', 'northsea', 'voice'] },
  { path: STEM_MERK_PAD, title: 'NorthSea brand voice', content: STEM_MERK_TEKST, tags: ['memory', 'northsea', 'voice'] },
] as const;
