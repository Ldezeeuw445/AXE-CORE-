import type { ProviderUsageSnapshot } from '@/infrastructure/persistence/providerUsageService';

/**
 * Wat er in de USAGE-band van een providerkaart staat.
 *
 * Dit stond in `ProviderCard.tsx`, naast het component. Dat kostte de hele
 * map zijn fast refresh: zodra een bestand iets anders dan componenten
 * exporteert, kan Vite de module niet meer warm vervangen en herlaadt hij de
 * pagina. Je verliest dan bij elke letter die je in een kaart verandert de
 * geopende instellingen en de geteste sleutels.
 *
 * Hij staat hier dus apart, naast `providerIcoon.tsx`, dat om dezelfde reden
 * al een eigen bestand was.
 *
 * De vier uitkomsten zijn met opzet alle vier even groot -- kop, regel,
 * detail. De kaart is een raster: een provider die alleen een rate-limit
 * teruggeeft mag geen andere hoogte krijgen dan een provider met een echte
 * balans, want dan lees je het verschil af aan de sprong in het raster in
 * plaats van aan de tekst.
 *
 * "No real measurement yet" is geen nul. Een provider die nog nooit een echte
 * call heeft gehad weet zijn resterende tegoed niet, en dat is iets anders dan
 * een tegoed van niets. Daarom staat er wat AXE wel weet en hoe je aan de rest
 * komt, en niet een cijfer dat we hebben verzonnen.
 */
export function usageTekst(snapshot?: ProviderUsageSnapshot | null): { kop: string; regel: string; detail: string } {
  if (!snapshot) return {
    kop: 'USAGE',
    regel: 'No real measurement yet',
    detail: 'Filled by real calls or Refresh usage.',
  };

  const b = snapshot.balance;
  if (b?.supported && b.kind === 'balance') {
    if ((b.provider === 'openrouter' || b.provider === 'openrouter2') && typeof b.limit_remaining === 'number') {
      const windowText = b.limit_reset ? ` · reset ${b.limit_reset}` : '';
      const week = typeof b.usage_weekly === 'number' ? ` · used this week ${b.usage_weekly.toFixed(2)}` : '';
      return {
        kop: 'BALANCE',
        regel: `${b.limit_remaining.toFixed(2)} credits resterend`,
        detail: `limiet ${typeof b.limit === 'number' ? b.limit.toFixed(2) : '—'}${week}${windowText}`,
      };
    }
    if (b.provider === 'elevenlabs' && typeof b.remaining === 'number') {
      const reset = b.reset_unix ? new Date(b.reset_unix * 1000).toLocaleDateString() : '—';
      return {
        kop: 'BALANCE',
        regel: `${b.remaining.toLocaleString()} credits resterend`,
        detail: `${(b.used ?? 0).toLocaleString()} / ${(b.limit ?? 0).toLocaleString()} used · reset ${reset}${b.tier ? ` · ${b.tier}` : ''}`,
      };
    }
    if (b.provider === 'deepseek' && b.balances?.length) {
      const first = b.balances[0];
      return {
        kop: 'BALANCE',
        regel: `${first.total_balance ?? '—'} ${first.currency ?? ''} available`.trim(),
        detail: `bought ${first.topped_up_balance ?? '—'} · grant ${first.granted_balance ?? '—'}`,
      };
    }
  }

  const quota = snapshot.quota ?? {};
  const vind = (suffix: string) => Object.entries(quota).find(([k]) => k.endsWith(suffix))?.[1];
  const req = vind('remaining-requests') ?? vind('requests-remaining');
  const tok = vind('remaining-tokens') ?? vind('tokens-remaining');
  const reqReset = vind('reset-requests') ?? vind('requests-reset');
  const tokReset = vind('reset-tokens') ?? vind('tokens-reset');
  if (req || tok) {
    return {
      kop: 'RATE LIMIT',
      regel: [req ? `${req} requests` : '', tok ? `${tok} tokens` : ''].filter(Boolean).join(' · ') + ' remaining',
      detail: [reqReset ? `requests reset ${reqReset}` : '', tokReset ? `tokens reset ${tokReset}` : ''].filter(Boolean).join(' · ') || 'last real provider response',
    };
  }

  if (b && b.supported === false) return {
    kop: 'USAGE',
    regel: 'Exact balance not available through this key',
    detail: 'AXE shows rate-limit headroom here as soon as the provider returns it on a real call.',
  };

  return {
    kop: 'USAGE',
    regel: 'Provider returned no remaining quota',
    detail: snapshot.updatedAt ? `last checked ${new Date(snapshot.updatedAt).toLocaleTimeString('en-GB')}` : '—',
  };
}
