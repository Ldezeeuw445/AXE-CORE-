/**
 * "Open de Upcomers website" -> een adres voor de Browser-tab.
 *
 * Luka, 2 dec: "als ik tegen axe zeg dat hij wat moet openen moet hij het ook
 * wel kunnen doen want hij kan het nu totaal niet". Gemeten: zo'n zin vond
 * geen tab, werd een taak voor de browser-agent, en die deed een curl en
 * meldde "HTTP 200". Er ging niets open.
 *
 * Deze functie herkent alleen wat zeker een website is: een adres in de zin
 * ("open github.com", "ga naar https://...") of een open-werkwoord met het
 * woord website/site/webpagina/homepage erbij. Zonder adres gaat het via
 * DuckDuckGo's "!ducky", dat meteen doorstuurt naar het eerste resultaat: de
 * site zelf, niet een lijst links. "Open Spotify" of "open trading" raakt dit
 * niet: dat zijn een Mac-app en een tab.
 */

const OPEN_WERKWOORD = /\b(open|openen|opent|ga naar|go to|goto|navigate to|take me to|naar|toon|show( me)?|pull up|bring up|zet .{0,30}open|laat .{0,40}zien)\b/i;
const WEBSITE_WOORD = /\b(website|web site|site|webpagina|webpage|homepage|webshop|web-?app)\b/i;
const VOLLEDIG_ADRES = /https?:\/\/[^\s"'<>]+/i;
/** Een kaal domein met een gangbare extensie: github.com, nos.nl, theupcomers.io.
 *  Geen .app: "open Notes.app" is een Mac-app, geen site. */
const KAAL_DOMEIN = /\b((?:[a-z0-9-]+\.)+(?:com|nl|be|de|io|ai|org|net|dev|co|eu|uk|me|tv|so|gg|xyz|tech|shop)(?:\/[^\s"'<>]*)?)(?=[\s.,;!?)]|$)/i;

/** Vul- en werkwoorden die niet bij de naam van de site horen. */
const VULWOORDEN = new RegExp(
  '\\b(' + [
    'hey', 'hoi', 'axe', 'kan je', 'kun je', 'wil je', 'can you', 'could you', 'please', 'pls', 'alsjeblieft', 'aub', 'even', 'voor mij', 'for me', 'nu',
    'open', 'openen', 'opent', 'ga naar', 'go to', 'goto', 'navigate to', 'take me to', 'naar', 'toon', 'show me', 'show', 'pull up', 'bring up', 'zet', 'laat', 'zien', 'mij', 'me',
    'de', 'het', 'een', 'the', 'a', 'an', 'van', 'of', 'op', 'in', 'browser', 'in de browser',
    'website', 'web site', 'site', 'webpagina', 'webpage', 'homepage', 'webshop', 'webapp', 'web-app',
  ].sort((a, b) => b.length - a.length).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\b',
  'gi',
);

function schoonAdres(ruw: string): string {
  const s = ruw.replace(/[.,;!?)]+$/, '');
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

/** Wat er over is als je werkwoorden en vulwoorden weghaalt: de naam van de site. */
export function siteNaam(tekst: string): string {
  return tekst
    .replace(/[?!.,;:"'“”‘’]+/g, ' ')
    .replace(VULWOORDEN, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Zoeken en meteen door naar het eerste resultaat. */
export function directNaarSite(naam: string): string {
  return `https://duckduckgo.com/?q=${encodeURIComponent(`!ducky ${naam}`)}`;
}

/**
 * Een adres als de zin vraagt om een website te openen, anders null (dan is
 * het een tab, een app of gewoon een vraag, en beslist de rest van de chat).
 */
export function webOpenAdres(tekst: string): string | null {
  const t = (tekst || '').trim();
  if (!t || !OPEN_WERKWOORD.test(t)) return null;
  const volledig = t.match(VOLLEDIG_ADRES);
  if (volledig) return schoonAdres(volledig[0]);
  const kaal = t.match(KAAL_DOMEIN);
  if (kaal) return schoonAdres(kaal[1]);
  if (!WEBSITE_WOORD.test(t)) return null;
  const naam = siteNaam(t);
  return naam.length >= 2 ? directNaarSite(naam) : null;
}
