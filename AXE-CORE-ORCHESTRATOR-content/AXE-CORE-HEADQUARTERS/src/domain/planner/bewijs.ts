/**
 * Bewijs van een geplande run: wat hij deed, en de ids/bestanden/rijen.
 * Geen output is 'no output', geen succes. Verzenden hoort in /wacht.
 */

export type RunBewijsStand = 'ok' | 'fail' | 'timeout' | 'skipped' | 'no_output' | 'running';

const SEND_KEYS = ['sent_email_id', 'resend_email_id', 'auto_send', 'mail_sent'] as const;

export interface RunBewijs {
  status: RunBewijsStand;
  did: string[];
  proof: string[];
  realWork: boolean;
  stoppedAtDraft: boolean;
}

function plat(v: unknown, pad = ''): Array<{ pad: string; waarde: string }> {
  if (v == null) return [];
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
    const s = String(v).trim();
    return s ? [{ pad, waarde: s }] : [];
  }
  if (Array.isArray(v)) {
    if (!v.length) return [];
    if (v.every((x) => typeof x === 'string' || typeof x === 'number')) {
      return [{ pad, waarde: v.map(String).slice(0, 8).join(',') }];
    }
    return v.flatMap((x, n) => plat(x, pad ? `${pad}[${n}]` : `[${n}]`));
  }
  if (typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => plat(x, pad ? `${pad}.${k}` : k));
  }
  return [];
}

function isBewijsSleutel(pad: string): boolean {
  const k = pad.toLowerCase();
  return /(^|\.|_)(id|ids|file|files|path|paths|row|rows|draft_id|approval_id|run_id|job_id)s?$/.test(k)
    || /(saved_draft|reply_draft|core_approvals|wacht)/i.test(k);
}

export function bewijsVanResultaat(
  status: string,
  output: string,
  resultaat: Record<string, unknown> = {},
): RunBewijs {
  const stoppedAtDraft = SEND_KEYS.some((k) => k in resultaat && resultaat[k]);
  const did: string[] = [];
  const proof: string[] = [];
  const extra = plat(resultaat);
  for (const { pad, waarde } of extra) {
    if (SEND_KEYS.includes(pad as typeof SEND_KEYS[number])) continue;
    if (pad === 'status' || pad === 'output' || pad === 'duration_ms' || pad === 'error') continue;
    if (isBewijsSleutel(pad)) proof.push(`${pad}:${waarde}`.slice(0, 120));
    else if (/^(did|action|saved|created|wrote|held)/i.test(pad)) did.push(`${pad}:${waarde}`.slice(0, 120));
  }
  const tekst = (output ?? '').trim();
  if (tekst && tekst !== 'no output') did.push(tekst.slice(0, 200));
  if (stoppedAtDraft) {
    did.push('held send for /wacht');
    proof.push('stopped_at:draft');
  }

  const raw = ['ok', 'fail', 'timeout', 'skipped', 'no_output', 'running'].includes(status)
    ? (status as RunBewijsStand)
    : 'fail';
  const realWork = raw === 'ok' && (tekst.length > 0 || proof.length > 0);
  const stand: RunBewijsStand = raw === 'ok' && !realWork ? 'no_output' : raw;
  return { status: stand, did, proof, realWork: stand === 'ok', stoppedAtDraft };
}

export function bewijsRegel(b: RunBewijs): string {
  if (b.status === 'no_output' || (!b.realWork && b.status === 'ok')) return 'no output';
  const delen = [
    ...b.did.slice(0, 3),
    ...(b.proof.length ? [`proof: ${b.proof.slice(0, 4).join('; ')}`] : []),
  ];
  return delen.join(' · ').slice(0, 400) || 'no output';
}

export function isGeenOutput(status: string | null | undefined, lastResult?: string | null): boolean {
  if (status === 'no_output') return true;
  return /^no output\b/i.test((lastResult ?? '').trim());
}
