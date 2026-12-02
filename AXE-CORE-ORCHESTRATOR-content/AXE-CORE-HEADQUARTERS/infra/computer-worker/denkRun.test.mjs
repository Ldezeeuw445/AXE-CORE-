import { describe, expect, it } from 'vitest';
import { denkArgv } from './denkRun.mjs';

describe('denk-run', () => {
  it('codex: alleen lezen, lege map, alleen het laatste antwoord', () => {
    const [bin, argv, uit] = denkArgv('codex.run', 'kies', '/tmp/x');
    expect(bin).toBe('codex');
    expect(argv).toEqual(expect.arrayContaining(['-s', 'read-only', '-C', '/tmp/x', '--skip-git-repo-check']));
    expect(argv).not.toContain('workspace-write');
    expect(uit).toBe('/tmp/x/antwoord.txt');
  });

  it('claude: geen schrijf- of shellrechten', () => {
    const [, argv] = denkArgv('claude_code.run', 'kies', '/tmp/x');
    expect(argv).not.toContain('--allowedTools');
    expect(argv).not.toContain('acceptEdits');
  });

  it('cursor: zonder --force', () => {
    const [, argv] = denkArgv('cursor.run', 'kies', '/tmp/x');
    expect(argv).not.toContain('--force');
  });
});

describe('kimi', () => {
  it('denk: headless stream-json in de lege map, model als kimi-code-alias', async () => {
    const { kimiAntwoord } = await import('./denkRun.mjs');
    const [bin, argv, uit] = denkArgv('kimi.run', 'kies', '/tmp/x', 'kimi-for-coding');
    expect(bin).toBe('kimi');
    expect(argv).toEqual(['-p', 'kies', '--output-format', 'stream-json', '-m', 'kimi-code/kimi-for-coding']);
    expect(uit).toBeNull();
    const out = [
      JSON.stringify({ role: 'assistant', content: 'kijk', tool_calls: [{ id: '1' }] }),
      JSON.stringify({ role: 'tool', tool_call_id: '1', content: 'x' }),
      JSON.stringify({ role: 'assistant', content: 'OK' }),
    ].join('\n');
    expect(kimiAntwoord(out)).toBe('OK');
    expect(kimiAntwoord('error: 403 Your current subscription does not have access to Kimi Code')).toBe('');
  });
});
