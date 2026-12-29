import { Router } from 'express';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAllowedIconUrl, isSafeSvg } from '../icon-policy.js';
import { createRateLimiter } from '../rate-limit.js';

// Proxies remote SVG/JSON icon catalogues through our own origin so the
// browser never faces CORS, COEP or third-party rate limits. Cache is
// in-memory + persisted to disk.
//
// Security:
//  - Only the exact hosts/paths the app needs are allowed (see icon-policy.js).
//    jsDelivr is restricted to the theSVG data file, never arbitrary repos.
//  - Upstream redirects are refused; responses are size- and time-capped.
//  - /svg responses must be standalone SVG documents with no active content
//    (scripts, event handlers, foreignObject, javascript: URLs) and are sent
//    with a sandbox CSP + nosniff so even a bypass cannot script our origin.
//  - /json responses must parse as JSON and are always sent as application/json.
export const iconsRouter = Router();

// Every icon-proxy response (success or error) is sandboxed and non-sniffable.
iconsRouter.use((_req, res, next) => {
  for (const [k, v] of Object.entries(ICON_RESPONSE_HEADERS)) res.setHeader(k, v);
  next();
});

const __dirname = dirname(fileURLToPath(import.meta.url));
// /tmp on Vercel (ephemeral), ./data locally
const cacheDir = process.env.VERCEL
  ? join('/tmp', 'icon-cache')
  : join(__dirname, '..', '..', 'data', 'icon-cache');
mkdirSync(cacheDir, { recursive: true });

const mem = new Map(); // url -> { at, body, type }
const TTL = 60 * 60 * 1000;
const MAX_ICON_BYTES = 2 * 1024 * 1024;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_MEM_ENTRIES = 2000;
const MAX_WARMUP_URLS = 240;

const ICON_RESPONSE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
};

function diskPath(url) {
  const name = Buffer.from(url).toString('base64url').slice(0, 120);
  return join(cacheDir, name);
}

function maxBytesFor(url) {
  return /\.json(?:$|\?)/i.test(url) ? MAX_JSON_BYTES : MAX_ICON_BYTES;
}

function readDisk(url, maxBytes) {
  const p = diskPath(url);
  if (!existsSync(p)) return null;
  try {
    const body = readFileSync(p);
    return body.length > maxBytes ? null : body;
  } catch {
    return null;
  }
}

async function fetchUpstream(parsed, maxBytes) {
  let upstream;
  try {
    upstream = await fetch(parsed, {
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'image/svg+xml,text/plain,application/json,*/*' },
    });
  } catch (err) {
    throw new Error(err && err.name === 'TimeoutError' ? 'upstream timed out' : 'upstream fetch failed');
  }
  if (upstream.status >= 300 && upstream.status < 400) throw new Error('upstream redirect not allowed');
  if (!upstream.ok) throw new Error(`upstream ${upstream.status}`);
  const declared = Number(upstream.headers.get('content-length') || 0);
  if (declared && declared > maxBytes) {
    throw Object.assign(new Error('upstream response too large'), { code: 'ETOOLARGE' });
  }
  const chunks = [];
  let total = 0;
  if (!upstream.body) return { body: Buffer.alloc(0), type: upstream.headers.get('content-type') || '' };
  const reader = upstream.body.getReader();
  for (;;) {
    let step;
    try {
      step = await reader.read();
    } catch {
      throw new Error('upstream read failed');
    }
    if (step.done) break;
    total += step.value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      throw Object.assign(new Error('upstream response too large'), { code: 'ETOOLARGE' });
    }
    chunks.push(Buffer.from(step.value));
  }
  return { body: Buffer.concat(chunks), type: upstream.headers.get('content-type') || '' };
}

async function getCached(url, parsed) {
  const maxBytes = maxBytesFor(url);
  const hit = mem.get(url);
  if (hit && Date.now() - hit.at < TTL) return hit;
  const disk = readDisk(url, maxBytes);
  if (disk) {
    const entry = { at: Date.now(), body: disk, type: '' };
    mem.set(url, entry);
    return entry;
  }
  const entry = await fetchUpstream(parsed, maxBytes);
  if (entry.body.length > maxBytes) {
    throw Object.assign(new Error('upstream response too large'), { code: 'ETOOLARGE' });
  }
  if (mem.size >= MAX_MEM_ENTRIES) mem.delete(mem.keys().next().value);
  const stored = { at: Date.now(), body: entry.body, type: entry.type };
  mem.set(url, stored);
  try {
    writeFileSync(diskPath(url), entry.body);
  } catch {
    // ignore disk errors
  }
  return stored;
}

function warmUp(urls) {
  // fetch in background with a concurrency pool
  let i = 0;
  const POOL = 12;
  async function pump() {
    while (i < urls.length) {
      const slice = urls.slice(i, i + POOL);
      i += POOL;
      await Promise.all(
        slice.map(async (url) => {
          const parsed = parseAllowedIconUrl(url);
          if (!parsed) return;
          try {
            await getCached(url, parsed);
          } catch {
            // ignore individual failures
          }
        }),
      );
    }
  }
  void pump();
}

const warmupLimit = createRateLimiter({
  windowMs: 60_000,
  max: 10,
  message: 'too many warmup requests — try again shortly',
});

// POST with a JSON body { urls: string[] } — query strings explode past the
// HTTP header size limit when thousands of icon URLs are prefetched.
iconsRouter.post('/warmup', warmupLimit, (req, res) => {
  const body = req.body || {};
  const urls = Array.isArray(body.urls)
    ? body.urls
        .filter((u) => typeof u === 'string' && parseAllowedIconUrl(u) !== null)
        .slice(0, MAX_WARMUP_URLS)
    : [];
  res.json({ ok: true, prefetched: urls.length });
  warmUp(urls);
});

iconsRouter.get('/json', async (req, res) => {
  const url = String(req.query.url ?? '');
  const parsed = parseAllowedIconUrl(url);
  if (!parsed) return res.status(403).json({ error: 'host not allowed' });
  try {
    const entry = await getCached(url, parsed);
    let text;
    try {
      text = entry.body.toString('utf8');
      JSON.parse(text);
    } catch {
      return res.status(502).json({ error: 'upstream is not valid JSON' });
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    for (const [k, v] of Object.entries(ICON_RESPONSE_HEADERS)) res.setHeader(k, v);
    res.send(entry.body);
  } catch (err) {
    console.error('[icons] json upstream failed:', (err && err.message) || err);
    return res.status(502).json({ error: 'upstream fetch failed' });
  }
});

iconsRouter.get('/svg', async (req, res) => {
  const url = String(req.query.url ?? '');
  const parsed = parseAllowedIconUrl(url);
  if (!parsed) return res.status(403).json({ error: 'host not allowed' });
  try {
    const entry = await getCached(url, parsed);
    const text = entry.body.toString('utf8');
    if (!isSafeSvg(text)) {
      return res.status(415).json({ error: 'upstream is not a safe SVG' });
    }
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    for (const [k, v] of Object.entries(ICON_RESPONSE_HEADERS)) res.setHeader(k, v);
    res.send(entry.body);
  } catch (err) {
    console.error('[icons] svg upstream failed:', (err && err.message) || err);
    return res.status(502).json({ error: 'upstream fetch failed' });
  }
});
