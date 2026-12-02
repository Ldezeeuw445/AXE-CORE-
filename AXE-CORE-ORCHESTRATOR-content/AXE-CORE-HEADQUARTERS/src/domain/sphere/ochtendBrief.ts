/**
 * Ochtendbrief op het 3D-vak: alleen bestaande bronnen, geen mock.
 *
 * Leeg = leeg. Agenda van vandaag mag erop zelfs als die geen aandachtstegel
 * is (tegel is alleen binnen 2 uur). Spoken audio hoort hier niet bij.
 */
import type { AandachtToon } from './podiumAandacht';

export interface OchtendBriefBron {
  id: string;
  kop: string;
  regel: string;
  route: string;
  toon: AandachtToon;
}

export interface OchtendBrief {
  titel: string;
  regels: OchtendBriefBron[];
}

export interface OchtendBriefInvoer {
  agenda: readonly { tijd: string; titel: string }[];
  verschuldigd: readonly string[];
  wacht: number;
  wachtTitels: readonly string[];
  concepten: readonly string[] | null;
  positiesDemo: readonly string[];
  dienstenDown: readonly string[];
  toestellenOffline: readonly string[];
  vpsWeg: boolean;
}

function tal(n: number, een: string, meer: string): string {
  return `${n} ${n === 1 ? een : meer}`;
}

function lijst(namen: readonly string[], max = 2): string {
  const kort = namen.map((n) => n.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, max);
  const rest = namen.length - kort.length;
  return kort.join(' · ') + (rest > 0 ? ` · +${rest}` : '');
}

/** Null als er vandaag niets te zeggen is. Geen invulling. */
export function ochtendBrief(i: OchtendBriefInvoer): OchtendBrief | null {
  const regels: OchtendBriefBron[] = [];

  if (i.vpsWeg || i.dienstenDown.length || i.toestellenOffline.length) {
    const delen = [
      ...(i.vpsWeg ? ['VPS not answering'] : []),
      ...i.dienstenDown.map((d) => `${d} down`),
      ...i.toestellenOffline.map((d) => `${d} offline`),
    ];
    regels.push({
      id: 'storing',
      kop: i.vpsWeg || i.dienstenDown.length ? 'Something is down' : tal(i.toestellenOffline.length, 'device offline', 'devices offline'),
      regel: lijst(delen, 3),
      route: i.vpsWeg || i.dienstenDown.length ? '/apps' : '/devices',
      toon: i.vpsWeg || i.dienstenDown.length ? 'fout' : 'let-op',
    });
  }

  if (i.agenda.length) {
    regels.push({
      id: 'agenda',
      kop: tal(i.agenda.length, 'event today', 'events today'),
      regel: i.agenda.map((a) => `${a.tijd} ${a.titel}`).slice(0, 3).join(' · '),
      route: '/calendar',
      toon: 'info',
    });
  }

  if (i.verschuldigd.length) {
    regels.push({
      id: 'verschuldigd',
      kop: tal(i.verschuldigd.length, 'reply you still owe', 'replies you still owe'),
      regel: lijst(i.verschuldigd),
      route: '/wacht',
      toon: 'let-op',
    });
  }

  if (i.wacht > 0) {
    regels.push({
      id: 'wacht',
      kop: `${i.wacht} waiting for your OK`,
      regel: lijst(i.wachtTitels) || 'Open Waiting on you',
      route: '/wacht',
      toon: 'let-op',
    });
  }

  if (i.concepten && i.concepten.length) {
    regels.push({
      id: 'northsea',
      kop: tal(i.concepten.length, 'NorthSea draft waiting', 'NorthSea drafts waiting'),
      regel: lijst(i.concepten),
      route: '/wacht',
      toon: 'let-op',
    });
  }

  if (i.positiesDemo.length) {
    regels.push({
      id: 'posities',
      kop: tal(i.positiesDemo.length, 'demo position', 'demo positions'),
      regel: lijst(i.positiesDemo),
      route: '/trading',
      toon: 'info',
    });
  }

  if (!regels.length) return null;
  return { titel: 'Morning brief', regels };
}

export function ochtendBriefSleutel(brief: OchtendBrief | null): string {
  if (!brief) return '';
  return `${brief.titel}\n${brief.regels.map((r) => `${r.id}|${r.kop}|${r.regel}`).join('\n')}`;
}
