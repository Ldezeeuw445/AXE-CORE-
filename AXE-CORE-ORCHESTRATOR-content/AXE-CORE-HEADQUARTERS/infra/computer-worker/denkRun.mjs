// Denk-aanroep: de stoel is alleen het BREIN van de lus op de VPS (provider_router.seat_prompt).
// 22-24 nov live: zo'n aanroep liep als gewone codeeropdracht -- werkbon, eigen worktree,
// schrijfrechten -- en Claude/Codex gingen zelf aan het werk (minuten per stap) en gaven
// tekst i.p.v. één actie. Hier: een lege tijdelijke map, alleen lezen, één antwoord.
import { join } from 'node:path';

/** [bin-sleutel, argv, pad van het antwoordbestand of null] voor één denk-run. */
export function denkArgv(tool, prompt, dir, model = '') {
  if (tool === 'codex.run') {
    const uit = join(dir, 'antwoord.txt');
    // -o: alleen het laatste bericht (stdout herhaalt het hele prompt, met JSON-voorbeelden).
    const argv = ['exec', prompt, '-C', dir, '-s', 'read-only', '--skip-git-repo-check', '-o', uit];
    if (model) argv.push('-m', model);
    return ['codex', argv, uit];
  }
  if (tool === 'kimi.run') {
    // `kimi -p` keurt elke tool zelf goed (geen alleen-lezen vlag); de lege map is de grens.
    const argv = ['-p', prompt, '--output-format', 'stream-json'];
    if (model) argv.push('-m', kimiModel(model));
    return ['kimi', argv, null];
  }
  if (tool === 'cursor.run') {
    const argv = ['-p', prompt, '--output-format', 'json'];
    if (model) argv.push('--model', model);
    return ['cursor-agent', argv, null];
  }
  // Claude: geen --allowedTools en geen acceptEdits -> headless mag hij niets schrijven of draaien.
  const argv = ['-p', prompt, '--output-format', 'json'];
  if (model) argv.push('--model', model);
  return ['claude', argv, null];
}

/** Kimi-model: aliassen uit ~/.kimi-code/config.toml heten "kimi-code/<naam>". */
export function kimiModel(model) {
  const m = String(model || '').trim();
  return !m || m.includes('/') ? m : `kimi-code/${m}`;
}

/** Laatste assistent-tekst uit Kimi's stream-json ({"role":"assistant","content":...} per regel). */
export function kimiAntwoord(stdout) {
  let laatste = '';
  for (const regel of String(stdout || '').split('\n')) {
    let b;
    try { b = JSON.parse(regel); } catch { continue; }
    if (b && b.role === 'assistant' && typeof b.content === 'string' && b.content.trim()) laatste = b.content;
  }
  return laatste.trim();
}
