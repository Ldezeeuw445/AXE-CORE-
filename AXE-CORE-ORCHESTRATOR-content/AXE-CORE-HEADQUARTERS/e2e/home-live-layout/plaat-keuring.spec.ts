/**
 * Plaatkeuring (Luka, 2 dec 2026: "elke pagina netjes, op de plaat, zoals de
 * browser-tab"). Loopt elke pagina langs in de ontwerpstand (?ontwerp=1, geen
 * backend nodig) en faalt als:
 *
 *  - er inhoud buiten de plaat steekt die geen ouder binnen de plaat knipt;
 *  - een vak met overflow: hidden tekst stilletjes afknipt (>24px);
 *  - de pagina horizontaal overloopt;
 *  - de plaat op een pagina met composer een andere hoogte heeft dan op de rest.
 *
 * Eerste meting 2 dec: Obsidian crashte, Trading-desk/Intel knipten de
 * RSI-strook af (141/104px), Trading-desk had een plaat van 624px, Portal en
 * Notifications hadden geen plaat. Allemaal gerepareerd; deze test houdt dat zo.
 *
 * Draaien: npx playwright test e2e/home-live-layout/plaat-keuring.spec.ts --trace off
 */
import { expect, test } from '@playwright/test';

const ROUTES = [
  '/status', '/wacht', '/apps', '/tasks', '/brief', '/chats', '/bureau', '/calendar', '/ledger',
  '/notifications', '/memory', '/memory/explore', '/memory/trading', '/obsidian', '/knowledge',
  '/trading', '/trading-desk', '/trading-intel', '/dax', '/bouwen', '/systeem', '/northsea', '/maps-3d',
  '/devices', '/eve', '/finance', '/mcp', '/infrastructure', '/terminals', '/settings', '/table-editor',
  '/cron-manager', '/control-plane', '/crewai', '/developer', '/code-editor', '/computer-use', '/device', '/portal',
];
// Een container met een andere Chromium dan de gepinde Playwright (cloudsessies):
// AXE_CHROMIUM=/opt/pw-browsers/chromium. Zonder variabele: de config.
if (process.env.AXE_CHROMIUM) test.use({ launchOptions: { executablePath: process.env.AXE_CHROMIUM } });

/** Eigen chat in plaats van de schilcomposer: plaat loopt door tot het dock. */
const ZONDER_COMPOSER = new Set(['/managers', '/ai-core', '/organization']);

test('elke pagina ligt netjes op de plaat', async ({ page }) => {
  test.setTimeout(20 * 60_000);
  await page.addInitScript(() => { try { localStorage.setItem('axe_look', 'black'); } catch { /* */ } });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  const fouten: string[] = [];
  const hoogtes = new Map<string, number>();
  for (const r of ROUTES) {
    await page.goto(`/?ontwerp=1#${r}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.axe-shell', { timeout: 60_000 });
    await page.waitForTimeout(2500);
    const crash = await page.getByText('This page crashed').count();
    if (crash) { fouten.push(`${r}: crasht`); continue; }
    const m = await page.evaluate(() => {
      const plaat = document.querySelector('.axe-shell .axe-tabruimte');
      if (!plaat) return null;
      const P = plaat.getBoundingClientRect();
      const zicht = (el: Element) => {
        const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
        return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05 && r.width > 2 && r.height > 2;
      };
      const uitsteek: string[] = []; const afgeknipt: string[] = [];
      for (const el of plaat.querySelectorAll('*')) {
        if (!zicht(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.bottom > P.bottom + 2 || r.right > P.right + 2 || r.left < P.left - 2) {
          let geknipt = false;
          for (let o = el.parentElement; o && o !== plaat.parentElement; o = o.parentElement) {
            const ov = getComputedStyle(o);
            if (/(hidden|auto|scroll|clip)/.test(ov.overflow + ov.overflowY + ov.overflowX)) {
              const or = o.getBoundingClientRect();
              if (or.bottom <= P.bottom + 2 && or.right <= P.right + 2) { geknipt = true; break; }
            }
          }
          if (!geknipt) uitsteek.push(`${el.tagName}.${String(el.className).slice(0, 40)}`);
        }
        const cs = getComputedStyle(el);
        if (/(hidden|clip)/.test(cs.overflowY) && (el as HTMLElement).clientHeight > 40
          && el.scrollHeight - (el as HTMLElement).clientHeight > 24 && cs.textOverflow !== 'ellipsis') {
          afgeknipt.push(`${el.tagName}.${String(el.className).slice(0, 40)}`);
        }
      }
      return { h: Math.round(P.height), uitsteek: uitsteek.slice(0, 3), afgeknipt: afgeknipt.slice(0, 3), overloop: document.documentElement.scrollWidth - innerWidth };
    });
    if (!m) { fouten.push(`${r}: geen plaat`); continue; }
    if (m.uitsteek.length) fouten.push(`${r}: steekt uit -- ${m.uitsteek.join(', ')}`);
    if (m.afgeknipt.length) fouten.push(`${r}: knipt af -- ${m.afgeknipt.join(', ')}`);
    if (m.overloop > 0) fouten.push(`${r}: loopt ${m.overloop}px horizontaal over`);
    if (!ZONDER_COMPOSER.has(r)) hoogtes.set(r, m.h);
  }
  // Eén plaathoogte voor alle pagina's met composer.
  const telling = new Map<number, number>();
  for (const h of hoogtes.values()) telling.set(h, (telling.get(h) ?? 0) + 1);
  const gewoon = [...telling.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  for (const [r, h] of hoogtes) if (Math.abs(h - (gewoon ?? h)) > 2) fouten.push(`${r}: plaat ${h}px, de rest ${gewoon}px`);
  expect(fouten, fouten.join('\n')).toEqual([]);
});
