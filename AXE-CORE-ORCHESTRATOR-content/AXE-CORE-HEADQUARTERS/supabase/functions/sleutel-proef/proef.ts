// sleutel-proef: werkt elke markt-data-sleutel van de Trading OS-engine echt?
//
// Waarom (1 dec 2026): engine-proxy `getEngineOpsHealth` zei "22/22 providers
// healthy" terwijl op 26 nov Twelve Data (401), NewsData (401), FMP (403,
// gratis plan) en Polygon/Massive (429) weigerden. Hij keek alleen óf een
// sleutel gezet was. Dit doet per sleutel één goedkope echte aanvraag.
//
// Dit bestand is puur (geen Deno), zodat vitest de naamregels en de
// classificatie kan toetsen. Wat eruit komt is alleen naam + status + http:
// NOOIT een waarde, URL of responstekst -- een URL draagt de sleutel in de
// query, en een fetch-fout kan die URL in zijn melding hebben.

export type ProefStatus = "works" | "refused" | "rate_limited" | "plan" | "unreachable";

export interface Uitslag {
  name: string;
  provider: string;
  status: ProefStatus;
  http: number | null;
  /** Kwam de waarde uit een JSON-blob-geheim (mergeEdgeEnv) en niet uit een eigen geheim? */
  via?: string;
}

interface Bron {
  listName: string;
  singleName: string;
  numberedPrefix: string;
}

/** Een sleutel met de naam waaronder hij gevonden is. */
export interface Gevonden {
  name: string;
  value: string;
}

// Dezelfde regels als parseKeyList in engine-proxy (index.ts): eerst de
// kommalijst, dan _1, _2 ... op nummer, dan de enkele naam; ontdubbeld op
// waarde. Hier dragen ze hun naam mee, zodat Luka weet WELKE hij vervangt.
export function sleutelLijst(env: Record<string, string>, b: Bron): Gevonden[] {
  const uit: Gevonden[] = [];
  const lijst = env[b.listName];
  if (lijst) {
    let i = 0;
    for (const deel of lijst.split(",")) {
      const v = deel.trim();
      if (!v) continue;
      i += 1;
      uit.push({ name: `${b.listName}#${i}`, value: v });
    }
  }
  Object.keys(env)
    .filter((k) => k.startsWith(b.numberedPrefix))
    .sort((a, c) => (Number(a.slice(b.numberedPrefix.length)) || 0) - (Number(c.slice(b.numberedPrefix.length)) || 0))
    .forEach((k) => {
      const v = (env[k] ?? "").trim();
      if (v) uit.push({ name: k, value: v });
    });
  const enkel = (env[b.singleName] ?? "").trim();
  if (enkel) uit.push({ name: b.singleName, value: enkel });
  return ontdubbel(uit);
}

function ontdubbel(rij: Gevonden[]): Gevonden[] {
  const gezien = new Set<string>();
  return rij.filter((g) => (gezien.has(g.value) ? false : (gezien.add(g.value), true)));
}

const bron = (stam: string): Bron => ({
  listName: `${stam}S`,
  singleName: stam,
  numberedPrefix: `${stam}_`,
});

/** Primair X_API_KEY*, alleen als die leeg is X_KEY* -- zoals engine-proxy. */
function metTerugval(env: Record<string, string>, stam: string): Gevonden[] {
  const primair = sleutelLijst(env, bron(`${stam}_API_KEY`));
  return primair.length > 0 ? primair : sleutelLijst(env, bron(`${stam}_KEY`));
}

export interface Provider {
  id: string;
  sleutels: (env: Record<string, string>) => Gevonden[];
  /** Eén goedkope aanvraag. Twelve Data /api_usage kost geen credits. */
  url: (k: string) => string;
}

const q = encodeURIComponent;

export const PROVIDERS: Provider[] = [
  {
    id: "twelvedata",
    sleutels: (e) => metTerugval(e, "TWELVEDATA"),
    url: (k) => `https://api.twelvedata.com/api_usage?apikey=${q(k)}`,
  },
  {
    // engine-proxy: Massive (ex-Polygon) eerst, dan Polygon; dezelfde sleutels
    // werken op api.massive.com. Ontdubbeld, dus een gekopieerde waarde één keer.
    id: "polygon",
    sleutels: (e) => ontdubbel([...metTerugval(e, "MASSIVE"), ...metTerugval(e, "POLYGON")]),
    url: (k) => `https://api.massive.com/v2/aggs/ticker/AAPL/prev?apiKey=${q(k)}`,
  },
  {
    id: "fmp",
    sleutels: (e) => metTerugval(e, "FMP"),
    url: (k) => `https://financialmodelingprep.com/stable/quote?symbol=AAPL&apikey=${q(k)}`,
  },
  {
    id: "finnhub",
    sleutels: (e) => metTerugval(e, "FINNHUB"),
    url: (k) => `https://finnhub.io/api/v1/quote?symbol=AAPL&token=${q(k)}`,
  },
  {
    id: "fred",
    sleutels: (e) => metTerugval(e, "FRED"),
    url: (k) => `https://api.stlouisfed.org/fred/series?series_id=DGS10&file_type=json&api_key=${q(k)}`,
  },
  {
    // Zelfde eindpunt als de engine (/news); kost één credit, daarom cachet de
    // VPS de uitslag drie uur.
    id: "newsdata",
    sleutels: (e) => metTerugval(e, "NEWSDATA"),
    url: (k) => `https://newsdata.io/api/1/news?apikey=${q(k)}&q=gold&language=en`,
  },
  {
    id: "thenews",
    sleutels: (e) => metTerugval(e, "THENEWS"),
    url: (k) => `https://api.thenewsapi.com/v1/news/all?api_token=${q(k)}&search=gold&language=en&limit=1`,
  },
  {
    id: "perigon",
    sleutels: (e) => metTerugval(e, "PERIGON"),
    url: (k) => `https://api.goperigon.com/v1/all?apiKey=${q(k)}&q=gold&size=1`,
  },
];

// ── Classificatie ─────────────────────────────────────────────────────────
// Providers zeggen "nee" op drie manieren: een http-code (401/403/429), een
// 400 met de sleutel als reden (FRED: "api_key is not registered"), of een
// 200 met een foutcode in de JSON (Twelve Data: {"code":401,"status":"error"};
// FMP: {"Error Message": "Invalid API KEY"}). Alle drie moeten tellen, anders
// staat er weer "healthy" boven een sleutel die niets doet.

const PLAN = /(upgrad|exclusively|subscription|your (current )?plan|paid plan|premium|not entitled|exclusive endpoint|special endpoint|not available under|legacy endpoint|restricted|not_authorized)/i;
const LIMIET = /(rate limit|too many requests|limit reach|run out of api credits|exceeded|quota|daily limit|requests per)/i;
const SLEUTEL = /(api[_ ]?key|apikey|api_token|token|unauthori[sz]ed|invalid key|authenticat)/i;

function bodyCode(json: unknown): number | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  // Twelve Data: {"code":401,"message":...,"status":"error"}; FRED: {"error_code":400,...}
  for (const k of ["code", "error_code", "status_code"]) {
    const v = o[k];
    if (typeof v === "number" && v >= 400) return v;
    if (typeof v === "string" && /^\d{3}$/.test(v) && Number(v) >= 400) return Number(v);
  }
  // NewsData: {"status":"error","results":{"code":"Unauthorized"|"RateLimitExceeded",...}}
  const r = o.results;
  if (o.status === "error" && r && typeof r === "object" && !Array.isArray(r)) {
    const c = String((r as Record<string, unknown>).code ?? "");
    if (/unauthori|apikey|invalid/i.test(c)) return 401;
    if (/ratelimit|toomany|limit/i.test(c)) return 429;
    if (/access|plan|upgrade/i.test(c)) return 403;
  }
  return null;
}

/** Foutzin uit de body (alleen om te classificeren; gaat nooit naar buiten). */
function foutTekst(json: unknown, ruw: string): string {
  if (json && typeof json === "object") {
    const o = json as Record<string, unknown>;
    const delen = [o["Error Message"], o.error, o.message, o.error_message, o.status === "ERROR" ? o.status : undefined,
      o.status === "NOT_AUTHORIZED" ? "not_authorized" : undefined];
    const r = o.results;
    if (r && typeof r === "object" && !Array.isArray(r)) delen.push((r as Record<string, unknown>).message);
    const t = delen.filter((d) => typeof d === "string" && d).join(" ");
    if (t) return t;
  }
  return ruw.slice(0, 600);
}

function opCode(code: number, tekst: string): ProefStatus {
  if (code === 429) return "rate_limited";
  if (code === 402) return "plan";
  if (code === 401) return "refused";
  if (code === 403) {
    // 403 is bij FMP/Polygon/Finnhub vaak "niet op jouw plan": de sleutel klopt,
    // het eindpunt is duurder. Dat vraagt een ander besluit dan een dode sleutel.
    if (LIMIET.test(tekst)) return "rate_limited";
    return PLAN.test(tekst) ? "plan" : "refused";
  }
  if (code === 400 || code === 422) {
    if (SLEUTEL.test(tekst)) return "refused";
    if (LIMIET.test(tekst)) return "rate_limited";
    return "unreachable";
  }
  return "unreachable";
}

export function classificeer(http: number, ruw: string): ProefStatus {
  let json: unknown;
  try {
    json = ruw ? JSON.parse(ruw) : null;
  } catch {
    json = null;
  }
  const tekst = foutTekst(json, ruw);
  if (http >= 200 && http < 300) {
    const code = bodyCode(json);
    if (code !== null) return opCode(code, tekst);
    if (json && typeof json === "object" && !Array.isArray(json)) {
      const o = json as Record<string, unknown>;
      // FMP: 200 + {"Error Message": "..."}; Polygon: 200 + {"status":"ERROR"|"NOT_AUTHORIZED"}
      const fout = o["Error Message"] ?? o.error ?? (o.status === "ERROR" || o.status === "NOT_AUTHORIZED" ? tekst : undefined);
      if (typeof fout === "string" && fout) {
        if (LIMIET.test(fout)) return "rate_limited";
        if (PLAN.test(fout)) return "plan";
        return "refused";
      }
    }
    // FMP gratis plan: 200 met een kale tekst "Restricted Endpoint ..." of "Premium Query Parameter".
    if (json === null && ruw && PLAN.test(ruw)) return "plan";
    return "works";
  }
  return opCode(http, tekst);
}

/** Probeer elke sleutel. `haal` is fetch (in de test nagebootst). */
export async function proefAlles(
  env: Record<string, string>,
  haal: (url: string) => Promise<{ status: number; text: () => Promise<string> }>,
  via: Record<string, string> = {},
): Promise<Uitslag[]> {
  const taken: Promise<Uitslag>[] = [];
  for (const p of PROVIDERS) {
    for (const g of p.sleutels(env)) {
      taken.push((async (): Promise<Uitslag> => {
        const basis: Uitslag = { name: g.name, provider: p.id, status: "unreachable", http: null };
        const stam = g.name.replace(/#\d+$/, "");
        if (via[stam]) basis.via = via[stam];
        try {
          const r = await haal(p.url(g.value));
          // Niet meer dan nodig lezen; de tekst verlaat deze functie nooit.
          const ruw = (await r.text()).slice(0, 4000);
          return { ...basis, status: classificeer(r.status, ruw), http: r.status };
        } catch {
          // Een fetch-fout kan de URL (met de sleutel) in zijn melding dragen:
          // daar komt niets van naar buiten, alleen "unreachable".
          return basis;
        }
      })());
    }
  }
  return Promise.all(taken);
}

// mergeEdgeEnv van engine-proxy: een leeg eigen geheim wordt gevuld uit een
// JSON-blob-geheim. Zonder dit zou de proef een sleutel missen die de engine
// wél gebruikt. `via` zegt per naam uit welke blob hij kwam.
const BLOBS = ["EDGE_PROVIDER_KEYS_JSON", "TRADING_OS_EDGE_KEYS_JSON", "EDGE_SECRETS_JSON"];

export function samengevoegdeEnv(basis: Record<string, string>): { env: Record<string, string>; via: Record<string, string> } {
  const env = { ...basis };
  const via: Record<string, string> = {};
  for (const blob of BLOBS) {
    const ruw = (env[blob] ?? "").trim();
    if (!ruw) continue;
    try {
      const o = JSON.parse(ruw);
      if (!o || typeof o !== "object" || Array.isArray(o)) continue;
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
        if (typeof v !== "string" || !v.trim()) continue;
        if (!(env[k] ?? "").trim()) {
          env[k] = v.trim();
          via[k] = blob;
        }
      }
    } catch {
      // ongeldige blob: engine-proxy slaat hem ook over
    }
  }
  return { env, via };
}
