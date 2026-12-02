/**
 * Twee lijsten in /wacht: wat Luka zelf nog moet beantwoorden, en open
 * klantverzoeken. Oudste eerst. Na één dag krijgt een verzoek een vlag.
 * Verzenden blijft Luka; niets gaat vanzelf.
 */
import type { WachtItem } from './wachtOpJou';

export const VRAAG_VLAAG_NA_MS = 24 * 60 * 60 * 1000;

export interface WachtLijsten {
  owed: WachtItem[];
  requests: Array<WachtItem & { vlag: boolean }>;
  rest: WachtItem[];
}

function oudsteEerst(a: WachtItem, b: WachtItem): number {
  return (a.sinds || '').localeCompare(b.sinds || '');
}

function isVerschuldigd(item: WachtItem): boolean {
  return item.soort === 'inbound_needs_human_review';
}

function isKlantVerzoek(item: WachtItem): boolean {
  return item.soort === 'reply_draft'
    || item.soort === 'deal_tasks_approval'
    || item.soort === 'action_queue_approval';
}

function teLangGewacht(sinds: string, nu: number): boolean {
  const t = Date.parse(sinds);
  if (!Number.isFinite(t)) return false;
  return nu - t >= VRAAG_VLAAG_NA_MS;
}

export function wachtLijsten(items: readonly WachtItem[], nu: number = Date.now()): WachtLijsten {
  const owed: WachtItem[] = [];
  const requests: Array<WachtItem & { vlag: boolean }> = [];
  const rest: WachtItem[] = [];
  for (const i of items) {
    if (isVerschuldigd(i)) owed.push(i);
    else if (isKlantVerzoek(i)) requests.push({ ...i, vlag: teLangGewacht(i.sinds, nu) });
    else rest.push(i);
  }
  owed.sort(oudsteEerst);
  requests.sort(oudsteEerst);
  rest.sort(oudsteEerst);
  return { owed, requests, rest };
}
