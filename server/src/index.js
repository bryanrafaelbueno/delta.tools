import express from 'express';
import { authRouter } from './routes/auth.js';
import { pluginsRouter } from './routes/plugins.js';
import { favoritesRouter } from './routes/favorites.js';
import { adminRouter } from './routes/admin.js';
import { iconsRouter } from './routes/icons.js';
import { proxyRouter } from './routes/proxy.js';
import { dbReady } from './db.js';
import { seoHtmlMiddleware, robotsHandler, sitemapHandler } from './seo.js';
import { APP_CSP, BASE_SECURITY_HEADERS, SANDBOX_PATH } from './security-headers.js';

// On Vercel the DB is pulled from Blob at boot — wait for it so requests
// never race a half-loaded database.
await dbReady;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '5mb' }));

// Security headers for every response. Individual routes (icon proxy,
// general proxy) may override Content-Security-Policy with a stricter policy.
app.use((req, res, next) => {
  const isSandbox = req.path === SANDBOX_PATH;
  for (const [key, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    // The plugin sandbox document must be frameable by the app; it keeps its
    // own restrictive meta CSP (see web/public/sandbox.html).
    if (isSandbox && key === 'X-Frame-Options') continue;
    res.setHeader(key, value);
  }
  if (isSandbox) {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  } else {
    res.setHeader('Content-Security-Policy', APP_CSP);
  }
  // Cross-origin isolation: required by ffmpeg.wasm (SharedArrayBuffer)
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  next();
});

app.use('/api/auth', authRouter);
app.use('/api/plugins', pluginsRouter);
app.use('/api/favorites', favoritesRouter);
app.use('/api/admin', adminRouter);
app.use('/api/icons', iconsRouter);
app.use('/api/proxy', proxyRouter);

app.get('/api/health', (_req, res) =>
  res.json({ ok: true, service: 'delta.tools' }),
);

// Serve built web app (local self-hosted AND the Vercel function): the Express
// middleware above sets COOP/COEP, which ffmpeg.wasm requires — serving the
// HTML through the function guarantees the headers are present.
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Local builds put the dist in web/dist; the Vercel build script also copies
// it into api/.web-dist so the serverless bundle always contains it.
const webDist = [join(__dirname, '..', '..', 'web', 'dist'), join(__dirname, '..', '..', 'api', '.web-dist')].find(
  (p) => existsSync(p),
);
if (webDist) {
  // Crawler endpoints BEFORE static so no stale copies in dist can shadow
  // the dynamically generated ones.
  app.get('/robots.txt', robotsHandler);
  app.get('/sitemap.xml', sitemapHandler);
  // index:false so every HTML request flows through the SEO-injecting
  // fallback below (static would otherwise serve the unmodified template).
  app.use(express.static(webDist, { index: false }));
  // Serve index.html with per-route title/description/canonical/JSON-LD
  // injected, so crawlers get correct metadata without executing JS.
  app.get(/^\/(?!api).*/, seoHtmlMiddleware(webDist));
}

export default app;

if (!process.env.VERCEL && !process.env.NO_LISTEN) {
  const PORT = process.env.PORT || 3001;
  app.listen(PORT, () => {
    console.log(`Delta.tools API listening on http://localhost:${PORT}`);
  });
}
