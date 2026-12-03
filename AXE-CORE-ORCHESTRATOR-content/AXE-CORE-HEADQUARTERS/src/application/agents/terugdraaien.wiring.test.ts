/** 4.3g: de lus moet elke schrijfactie noteren, en de editor moet de knop tonen. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const lus = readFileSync('src/application/agents/localCodeAgent.ts', 'utf8');
const editor = readFileSync('src/presentation/pages/CodeEditorPage.tsx', 'utf8');

describe('terugdraaien bedraad', () => {
  it('de agentlus noteert direct na elke schrijfactie', () => {
    expect(lus).toMatch(/await writeWorkspaceFile\(patch\.file, uitkomst\.inhoud\);\s*\n\s*if \(opts\.snapshot\) noteerSchrijf\(opts\.snapshot, patch\.file, current, uitkomst\.inhoud\);/);
    expect(lus.match(/writeWorkspaceFile\(/g)?.length).toBe(1);
  });
  it('Agent Mode geeft het snapshot mee en biedt Undo this run', () => {
    expect(editor).toContain('const snapshot = nieuweSnapshot();');
    expect(editor).toMatch(/signal: controller\.signal,\s*\n\s*snapshot,/);
    expect(editor).toContain("label: 'Undo this run'");
  });
});
