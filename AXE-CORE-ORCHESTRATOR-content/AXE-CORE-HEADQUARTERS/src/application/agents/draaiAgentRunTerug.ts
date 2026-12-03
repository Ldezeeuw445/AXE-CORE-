/**
 * Voert een terugdraaiplan uit op de werkmap (zie domain/codeStudio/terugdraaien.ts).
 * Lezen en schrijven zijn in te pluggen voor tests.
 */
import { readWorkspaceFile, writeWorkspaceFile } from '@/infrastructure/persistence/workspaceFilesService';
import { terugdraaiPlan, type RunSnapshot, type TerugdraaiPlan } from '@/domain/codeStudio/terugdraaien';

export interface TerugdraaiUitkomst extends TerugdraaiPlan {
  /** Bestanden die teruggezet moesten worden maar waar schrijven faalde. */
  mislukt: string[];
}

export async function draaiAgentRunTerug(
  s: RunSnapshot,
  io: { lees: (f: string) => Promise<string>; schrijf: (f: string, inhoud: string) => Promise<unknown> } = {
    lees: readWorkspaceFile, schrijf: writeWorkspaceFile,
  },
): Promise<TerugdraaiUitkomst> {
  const huidig = new Map<string, string | null>();
  for (const f of s.origineel.keys()) {
    try { huidig.set(f, await io.lees(f)); } catch { huidig.set(f, null); }
  }
  const plan = terugdraaiPlan(s, huidig);
  const mislukt: string[] = [];
  const gelukt: TerugdraaiPlan['herstel'] = [];
  for (const h of plan.herstel) {
    try { await io.schrijf(h.bestand, h.inhoud); gelukt.push(h); } catch { mislukt.push(h.bestand); }
  }
  return { ...plan, herstel: gelukt, mislukt };
}

export function terugdraaiTekst(u: TerugdraaiUitkomst): string {
  const delen: string[] = [];
  if (u.herstel.length) delen.push(`Restored ${u.herstel.length} file${u.herstel.length === 1 ? '' : 's'}.`);
  if (u.conflict.length) delen.push(`Left alone (changed after the run): ${u.conflict.join(', ')}.`);
  if (u.mislukt.length) delen.push(`Could not write: ${u.mislukt.join(', ')}.`);
  if (!delen.length) delen.push('Nothing to undo: the files are already as before the run.');
  return delen.join(' ');
}
