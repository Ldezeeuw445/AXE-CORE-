import path from 'path';
import { execSync } from 'node:child_process';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { devProxy } from './vite.proxy';
import { VitePWA } from 'vite-plugin-pwa';

// Vite only exposes VITE_-prefixed vars to client code, and it never puts the
// plain ones into `process.env` for the config file itself. Everything here
// that reads `process.env` is server-side config — proxy bearer tokens, ports,
// upstream targets — so without this they were only ever set when someone
// happened to export them in the shell. That is why the /proxy/axecore dev
// proxy forwarded requests with no Authorization header and every memory write
// came back 401.
//
// The empty prefix loads every var, not just VITE_ ones. Real shell variables
// win over .env so CI and one-off overrides keep working.
// Het laden van .env en de proxy-tabel staan nu in vite.proxy.ts, zodat de
// stage-entry dezelfde tabel gebruikt in plaats van een kopie. De import doet
// het env-werk: ES-imports draaien vóór deze module-body, dus alles hieronder
// ziet dezelfde process.env als voorheen.

// PORT/BASE_PATH are provided by the Replit workflow for dev/preview. They are
// irrelevant to `vite build` (no server is started), so fall back to sane
// defaults instead of throwing — this keeps standalone builds (e.g. Vercel)
// working without Replit-specific env vars.
const isBuildCommand = process.argv.includes('build');
const rawPort = process.env.PORT;

if (!rawPort && !isBuildCommand) {
  throw new Error(
    'PORT environment variable is required but was not provided.',
  );
}

const port = Number(rawPort ?? 5000);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const isGitHubPages = process.env.GITHUB_PAGES === 'true';
const basePath = isGitHubPages ? '/AXE-CORE-/' : (process.env.BASE_PATH ?? '/');
const isReplit = process.env.REPL_ID !== undefined;

/**
 * ANDROID_SHELL=1 builds the copy that ships inside the AXE Core Android APK.
 *
 * The service worker is switched off for that build on purpose. It cannot
 * register on the WebView's appassets origin — the app catches the rejection
 * and shows it as a red error banner — and even if it could, a worker
 * precaching ~10 MB would keep serving the old files after the in-app bundle
 * updater installed a new build, which is the exact problem the updater exists
 * to solve. Web and Tauri builds are untouched.
 */
const isAndroidShell = process.env.ANDROID_SHELL === '1';

/**
 * Een Tauri-bouw (desktop óf `tauri android`) serveert deze bundle zelf van
 * tauri.localhost / uit de APK — er is geen /sw.js. De VitePWA-plugin injecteert
 * anders een registratie-script (injectRegister) dat de service worker tóch
 * probeert te registreren; dat faalt op tauri.localhost en kwam als rode
 * foutbanner over de app. Tauri zet TAURI_ENV_PLATFORM wanneer het de
 * beforeBuildCommand draait, dus zo herkennen we die bouw en zetten we PWA uit.
 */
const isTauriBuild =
  process.env.TAURI_ENV_PLATFORM !== undefined || process.env.AXE_TAURI_BUILD === '1';

/**
 * Which build is this, stamped in at build time.
 *
 * From the Mac Mini's branch, and it answers a question that has cost real
 * time: an APK or a bundle that looks current but is not. src/domain/buildStamp
 * reads __BUILD_STAMP__ and was already carried over -- it just had nothing to
 * read, because this config never defined it.
 */
const BUILD_STAMP = {
  at: new Date().toISOString(),
  commit: (() => {
    // A caller that builds from a copy without .git (the Android build uses `git archive`) passes
    // the commit it archived. Otherwise the stamp read "unknown" on every phone build.
    if (process.env.AXE_BUILD_COMMIT) return process.env.AXE_BUILD_COMMIT;
    try {
      return execSync('git rev-parse --short HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      // A build from a tarball or a detached copy has no git. An unknown
      // commit is honest; a fabricated one is worse than none.
      return 'unknown';
    }
  })(),
};

// Functievorm, niet een plat object: alleen zo vertelt Vite ons of dit een
// bouw is of een dev-server. process.env.NODE_ENV is hier nog niet gezet --
// nagemeten, de nepdata stond gewoon in dist/public toen ik daarop vertrouwde.
export default defineConfig(async ({ command }) => ({
  base: basePath,
  define: { __BUILD_STAMP__: JSON.stringify(BUILD_STAMP) },
  plugins: [
    react(),
    VitePWA({
      // Desktop-Tauri houdt de zelf-opruimende worker (selfDestroying); een
      // APK-bouw (AXE_TAURI_BUILD=1) zet PWA volledig uit — geen sw.js, geen
      // injectie, geen foutbanner. Web blijft gewoon een PWA.
      disable: isAndroidShell || process.env.AXE_TAURI_BUILD === '1',
      selfDestroying: isTauriBuild,
      registerType: 'autoUpdate',
      injectRegister: (isAndroidShell || isTauriBuild) ? false : 'script',
      manifest: false, // We use our own public/manifest.json
      workbox: {
        // De meldingenkant van de worker. `generateSW` schrijft de worker zelf,
        // dus eigen code kan er alleen via importScripts in -- en dat is genoeg
        // voor twee handlers. Overstappen op injectManifest zou betekenen dat
        // wij de hele cache-strategie gaan onderhouden, en juist die worker
        // heeft hier al een geschiedenis (zie skipWaiting hieronder).
        // Het bestand staat in public/ en wordt dus ongewijzigd meegekopieerd.
        importScripts: ['/axe-push-sw.js'],
        // `registerType: 'autoUpdate'` zet deze twee NIET automatisch: de plugin
        // doet dat alleen als `injectRegister` 'auto' of leeg is, en hierboven
        // staat 'script'. Gevolg tot 1 okt 2026: geen skipWaiting, geen
        // clientsClaim in de gebouwde sw.js (nagemeten), dus een nieuwe versie
        // bleef eeuwig in `waiting` zolang er een venster openstond. Op een
        // geïnstalleerde iOS-PWA is dat altijd -- die staat in de app-switcher.
        // Luka's telefoon kon dagen een oude bundel tonen.
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // 8 MB. The main chunk was 3.7 MB when this was set to 5, and is 5.24 MB
        // now — a limit written against a measurement ages badly, and when it
        // is crossed the build FAILS rather than warning, so the next person
        // meets it as a broken build with no obvious link to bundle growth.
        //
        // Worth its own look, separately: 5.24 MB in ONE chunk is a lot to hand
        // a phone on a cold load, and the build already suggests
        // build.rollupOptions.output.manualChunks for exactly this.
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,woff,ttf}'],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/a\.basemaps\.cartocdn\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'carto-tiles',
              expiration: { maxEntries: 500, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
          {
            urlPattern: /^https:\/\/(api|proxy)\./i,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-cache',
              expiration: { maxEntries: 50, maxAgeSeconds: 5 * 60 },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
    ...(isReplit
      ? [
          await import('@replit/vite-plugin-runtime-error-modal').then((m) =>
            m.default(),
          ),
          await import('@replit/vite-plugin-cartographer').then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname, '..'),
            }),
          ),
          await import('@replit/vite-plugin-dev-banner').then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      // LET OP DE VOLGORDE. Vite werkt aliassen af in de volgorde waarin ze
      // staan, en '@' matcht als voorvoegsel op alles. Stond deze regel
      // eronder, dan was het pad al herschreven naar absoluut en kwam hij
      // nooit aan de beurt -- precies wat er gebeurde: de nepdata stond na
      // twee bouwrondes nog gewoon in dist/public.
      //
      ...(command === 'build'
        ? { '@/infrastructure/supabase/ontwerpData': path.resolve(import.meta.dirname, 'src/infrastructure/supabase/ontwerpData.leeg.ts') }
        : {}),
      // De verzonnen rijen van de ontwerpmodus mogen een echte app niet halen.
      // `import.meta.env.DEV` snoeit de aanroeper weg, maar NIET de data zelf:
      // die wordt op modulniveau met een functieaanroep opgebouwd en dat durft
      // Rollup niet weg te gooien. Nagemeten -- "Voorbeeld agent" stond
      // gewoon in dist/public.
      //
      // Vandaar een omleiding in plaats van vertrouwen op snoeien: in een bouw
      // wijst de import naar een leeg bestand, dus er ís niets om mee te nemen.
      // Controleer met: npm run build && grep -rc "Voorbeeld agent" dist/public/
      '@': path.resolve(import.meta.dirname, 'src'),
    },
    dedupe: ['react', 'react-dom'],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
    rollupOptions: {
      /* Twee pagina's: de app, en de bureaubladwidget (src-tauri/src/widgets.rs).
       * Een widget laadt alleen widget.html en wat die importeert -- niet de
       * hele app van 5 MB per venster. */
      input: {
        main: path.resolve(import.meta.dirname, 'index.html'),
        widget: path.resolve(import.meta.dirname, 'widget.html'),
      },
      output: {
        /* ── Eén brok van 5,19 MB was het probleem ────────────────────────
         *
         * Alles zat in index-*.js, dus bij elke koude start las de app 5,2 MB
         * javascript in voordat er iets op het scherm kwam -- inclusief de
         * kaartenbibliotheek als je naar Settings ging, en de terminal-emulator
         * als je naar Home ging.
         *
         * Deze drie worden elk op één plek gebruikt en zijn samen een groot
         * deel van dat gewicht. Als losse brokken laden ze pas wanneer de tab
         * die ze nodig heeft geopend wordt.
         *
         * De opmerking bij maximumFileSizeToCacheInBytes hierboven noemde deze
         * aanpak al met zoveel woorden; dit is de opvolging ervan. */
        manualChunks: {
          three: ['three'],
          maplibre: ['maplibre-gl'],
          xterm: ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-web-links'],
        },
      },
    },
  },
  server: {
    port,
    strictPort: true,
    host: '0.0.0.0',
    allowedHosts: true,
    fs: {
      strict: true,
    },
    proxy: devProxy(),
  },
  preview: {
    port,
    host: '0.0.0.0',
    allowedHosts: true,
  },
}));
