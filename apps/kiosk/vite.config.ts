import { createHash } from 'node:crypto';
import { cpSync, createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const here = fileURLToPath(new URL('.', import.meta.url));
const templatesDir = resolve(here, '../../templates');

const mime: Record<string, string> = {
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/**
 * Templates live outside the app (repo-root /templates) and are loaded at
 * runtime. In dev they are served from disk at /templates; on build they are
 * copied next to the bundle. The application code never imports them.
 */
function templates(): Plugin {
  return {
    name: 'accurova-templates',
    configureServer(server) {
      server.middlewares.use('/templates', (req, res, next) => {
        const rel = normalize(decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/'));
        const file = join(templatesDir, rel);
        if (!file.startsWith(templatesDir) || !existsSync(file) || !statSync(file).isFile()) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        const type = mime[extname(file).toLowerCase()];
        if (!type) return next();
        res.setHeader('Content-Type', type);
        res.setHeader('Cache-Control', 'no-cache');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      cpSync(templatesDir, resolve(here, 'dist/templates'), { recursive: true });
    },
  };
}

/**
 * Precache entries for every template file, hashed at config time. Templates
 * are copied into dist by the plugin above, possibly after Workbox globs the
 * bundle, so they are listed explicitly: a booth that has loaded once can
 * then run a whole session with no network.
 */
function templatePrecacheEntries(): { url: string; revision: string }[] {
  const entries: { url: string; revision: string }[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir)) {
      const file = join(dir, name);
      if (statSync(file).isDirectory()) {
        walk(file, `${prefix}${name}/`);
      } else if (mime[extname(name).toLowerCase()]) {
        const revision = createHash('sha1').update(readFileSync(file)).digest('hex').slice(0, 16);
        entries.push({ url: `/templates/${prefix}${name}`, revision });
      }
    }
  };
  if (existsSync(templatesDir)) walk(templatesDir, '');
  return entries;
}

const appVersion = (JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as { version: string }).version;
const buildCommit = (
  process.env.WORKERS_CI_COMMIT_SHA ??
  process.env.CF_PAGES_COMMIT_SHA ??
  process.env.GITHUB_SHA ??
  'dev'
).slice(0, 7);

export default defineConfig(({ mode }) => ({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __BUILD_COMMIT__: JSON.stringify(buildCommit),
  },
  plugins: [
    react(),
    tailwindcss(),
    templates(),
    // Cameras need a secure context. `npm run dev:lan` serves HTTPS with a
    // self-signed certificate so a tablet on the same Wi-Fi can open the page.
    ...(mode === 'lan' ? [basicSsl()] : []),
    VitePWA({
      // Registration is manual (main.tsx) so updates can be deferred to
      // the welcome screen instead of reloading mid-guest.
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'Accurova Photobooth',
        short_name: 'Photobooth',
        description: 'Self-service AI photo booth by Accurova.',
        display: 'standalone',
        orientation: 'any',
        background_color: '#111318',
        theme_color: '#111318',
        start_url: '/',
        icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        // The whole app shell, so the booth opens offline after one visit.
        globPatterns: ['**/*.{js,css,html,svg,png,jpg,jpeg,webp,webmanifest}'],
        globIgnores: ['templates/**'],
        additionalManifestEntries: templatePrecacheEntries(),
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
        // A new build waits until the booth reaches the welcome screen
        // (features/kiosk/swUpdate), then activates and reloads. Outdated
        // shell caches are dropped on activation; IndexedDB (vault,
        // queue, session) is a separate store and is never touched.
        skipWaiting: false,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // SPA routes (/kiosk/<template>) must boot offline: navigations
        // fall back to the precached shell.
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/templates\//, /^\/api\//],
        // Template JSON must always be fresh; assets can be cached for offline resilience.
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/templates/') && url.pathname.endsWith('.json'),
            handler: 'NetworkFirst',
            options: { cacheName: 'template-config', networkTimeoutSeconds: 4 },
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/templates/'),
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'template-assets' },
          },
          // On-device background removal loads its WASM runtime and model from
          // CDNs. Cache-first: after one online warm-up session, segmentation
          // works with no network at all.
          {
            urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@[^/]+\/wasm\//,
            handler: 'CacheFirst',
            options: {
              cacheName: 'mediapipe-wasm',
              expiration: { maxEntries: 32, maxAgeSeconds: 60 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            urlPattern: /^https:\/\/storage\.googleapis\.com\/mediapipe-models\//,
            handler: 'CacheFirst',
            options: {
              cacheName: 'mediapipe-model',
              expiration: { maxEntries: 8, maxAgeSeconds: 60 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  server: { port: 5173 },
}));
