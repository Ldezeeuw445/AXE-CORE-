import type { ToolCatalogEntry } from '@/domain/tools/toolCatalog';

export const BROWSER_AGENT_CATALOG: ToolCatalogEntry[] = [
  {
    // Luka, 2 dec: "als ik tegen axe zeg dat hij wat moet openen moet hij het
    // ook wel kunnen doen". Tot nu toe deed AXE dan een curl en meldde
    // "HTTP 200", terwijl er niets openging.
    id: 'browser_open',
    marker: 'BROWSER_OPEN',
    shortForm: '[BROWSER_OPEN:]',
    gate: 'auto',
    pattern: /\[BROWSER_OPEN:\s*"?(https?:\/\/[^\s"\]]{1,500})"?\s*\]/,
    stripPattern: /\[BROWSER_OPEN:\s*"?[^\]]*\]/g,
    promptDoc: `🧭 **Open a website for Luka in the AXE browser** (the Browser tab, a real WebKit page like Safari), no approval needed: \`[BROWSER_OPEN: "https://www.theupcomers.com"]\`
Use this whenever he says "open X", "ga naar X", "zet X open", "laat X zien" about a website, web app, or an online account page — with or without a URL. Pick the real address yourself (the official site of what he names). If you are not sure of the exact address, open a search instead: \`[BROWSER_OPEN: "https://www.google.com/search?q=the+upcomers"]\`.
Opening is the answer: never reply to an open request by fetching the page, running curl, or reporting an HTTP status. Say in one short line what you opened.
Not for AXE's own tabs (trading, memory, ...: those open by name) and not for doing things ON the page (clicking, filling forms): that is [BROWSER_AGENT:].
Example: "Opent hij. [BROWSER_OPEN: "https://github.com/Ldezeeuw445"]"`,
  },
  {
    id: 'browser_agent',
    marker: 'BROWSER_AGENT',
    shortForm: '[BROWSER_AGENT:]',
    gate: 'approval',
    approvalKind: 'agent',
    pattern: /\[BROWSER_AGENT:\s*"([^"]{1,500})"\s*\]/,
    stripPattern: /\[BROWSER_AGENT:\s*"[^"]*"\s*\]/g,
    promptDoc: `🌐 **Drive a real browser** — navigate, click, type, read, on an actual headless Chromium (Playwright, VPS-side), not a fetch-and-read-text: \`[BROWSER_AGENT: "book me a table for 2 tonight at 8pm on OpenTable"]\`
Same mandatory-approval contract as [EXEC:]/[AGENT:] — this can click real buttons and submit real forms, so it's never auto-run. Runs a multi-turn loop (up to 6 steps: navigate → read → click/type → read → …) and reports back what it actually did with the real resulting page state each turn — never claim an action succeeded without that real feedback. Previously only reachable from the Browser page's own panel; this marker is the same engine, usable straight from chat. If it hits a wall (login required, CAPTCHA, selector not found) it says so honestly and stops rather than guessing.
Example: "Ik ga dat voor je opzoeken. [BROWSER_AGENT: "search nu.nl for today's weather in Amsterdam and read the forecast"]"`,
  },
];
