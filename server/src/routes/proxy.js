import { Router } from 'express';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { validatePublicUrl, UrlGuardError } from '../url-guard.js';
import { createRateLimiter } from '../rate-limit.js';

// Generic HTTP proxy so plugins can fetch remote content (e.g. YouTube pages
// and stream URLs) without tripping browser CORS or the sandbox's connect-src.
//
// Prefers `curl` for upstream fetches (browser-like TLS fingerprint). Falls
// back to node:https when curl isn't installed.
//
// Security:
//  - Every URL (initial + each redirect hop) is validated by validatePublicUrl:
//    http(s) only, no credentials, no localhost/private/reserved IPv4 or IPv6,
//    DNS answers must all be public. Connections are pinned to the validated
//    IP for curl (--resolve) / node (custom lookup) to prevent DNS rebinding.
//  - Redirects are followed manually (curl runs with --max-redirs 0) so each
//    hop is re-validated.
//  - Request bodies are written to curl's stdin (--data-binary @-); user data
//    is never passed as a curl argument, so values starting with '@' cannot
//    read local files.
//  - Upstream responses carry a sandbox CSP so proxied HTML/JS cannot execute
//    in the app's origin.

export const proxyRouter = Router();

const MAX_BYTES = 256 * 1024 * 1024; // 256 MB cap (videos can be big)
const TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 6;
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MAX_REQUEST_HEADERS = 32;
const MAX_HEADER_VALUE = 1024;

const execFileAsync = promisify(execFile);
let hasCurl = null;

const RATE_WINDOW_MS = 60_000;
const RATE_MAX = Math.max(1, Number(process.env.PROXY_RATE_LIMIT) || 120);

// Headers a caller may not set on the upstream request. Cookies are stripped
// so plugins cannot impersonate the user's session; Host/forwarding headers
// are blocked so the proxy cannot be pointed at a different virtual host.
const BLOCKED_REQUEST_HEADERS = new Set([
  'cookie',
  'cookie2',
  'content-length',
  'host',
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-authenticate',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
]);

const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

function sanitizeRequestHeaders(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [k, v] of Object.entries(input)) {
    if (Object.keys(out).length >= MAX_REQUEST_HEADERS) break;
    if (typeof k !== 'string' || typeof v !== 'string') continue;
    if (!HEADER_NAME_RE.test(k)) continue;
    if (/[\r\n\0]/.test(v)) continue;
    if (BLOCKED_REQUEST_HEADERS.has(k.toLowerCase())) continue;
    out[k] = v.slice(0, MAX_HEADER_VALUE);
  }
  return out;
}

// ---- low-level curl runner (binary-safe, body via stdin) ----

function runCurl(args, { input = null, maxBytes = MAX_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn('curl', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      reject(Object.assign(new Error('curl failed to start'), { code: 'ECURL' }));
      return;
    }
    const out = [];
    let outLen = 0;
    const err = [];
    let errLen = 0;
    let tooLarge = false;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };

    child.stdout.on('data', (chunk) => {
      outLen += chunk.length;
      if (outLen > maxBytes + 1024 * 1024) {
        tooLarge = true;
        child.kill('SIGKILL');
        return;
      }
      out.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (errLen < 8192) {
        err.push(chunk);
        errLen += chunk.length;
      }
    });
    child.on('error', () => finish(reject, Object.assign(new Error('curl failed to start'), { code: 'ECURL' })));
    child.on('close', (code) => {
      if (tooLarge) {
        finish(reject, Object.assign(new Error('response too large'), { code: 'ETOOLARGE' }));
        return;
      }
      if (code !== 0) {
        const stderr = Buffer.concat(err).toString('utf8').trim();
        const reason = stderr.split('\n').pop() || 'curl failed';
        finish(reject, Object.assign(new Error(reason), { code: 'ECURL' }));
        return;
      }
      finish(resolve, Buffer.concat(out));
    });
    child.stdin.on('error', () => {});
    if (input !== null && input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

// ---- upstream via curl (browser-like TLS fingerprint) ----

/**
 * Perform one upstream request with curl. `target` is a validated target from
 * validatePublicUrl(). Redirects are NOT followed here; the Location URL is
 * returned so the caller can validate the next hop.
 */
export async function curlFetch(target, { method = 'GET', headers = {}, body = null } = {}) {
  const args = [
    '-q', // ignore any local curl config
    '-sS',
    '--proto', '=http,https',
    '--proto-redir', '=http,https',
    '--max-redirs', '0',
    '--max-time', String(Math.ceil(TIMEOUT_MS / 1000)),
    '--max-filesize', String(MAX_BYTES),
    '-H', `User-Agent: ${UA}`,
    '-H', 'Accept: */*',
    '-H', 'Accept-Language: en-US,en;q=0.9',
  ];
  for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  args.push('-w', '\n__STATUS:%{http_code}__TYPE:%{content_type}__REDIR:%{redirect_url}');
  if (method === 'POST') args.push('-X', 'POST');
  if (body !== null && body !== undefined) args.push('--data-binary', '@-');
  if (!target.isLiteralIp && target.address) {
    const addr = target.address.includes(':') ? `[${target.address}]` : target.address;
    args.push('--resolve', `${target.hostname}:${target.port}:${addr}`);
  }
  args.push(target.url);

  const buf = await runCurl(args, { input: body === null || body === undefined ? null : String(body) });
  const marker = Buffer.from('\n__STATUS:');
  const markerIdx = buf.lastIndexOf(marker);
  const outBody = markerIdx >= 0 ? buf.subarray(0, markerIdx) : buf;
  const meta = markerIdx >= 0 ? buf.subarray(markerIdx + 1).toString('utf8') : '';
  const status = Number(/__STATUS:(\d+)/.exec(meta)?.[1] ?? 0);
  const type = /__TYPE:([^\r\n]*?)(?=__REDIR:|$)/.exec(meta)?.[1]?.trim() || 'application/octet-stream';
  const redirectUrl = /__REDIR:([^\r\n]*)/.exec(meta)?.[1]?.trim() || '';
  return {
    status: status >= 100 && status <= 599 ? status : 502,
    type,
    body: outBody,
    redirectUrl,
    isCurl: true,
  };
}

// ---- upstream via node:https (HTTP/1.1 fallback) ----

function rawFetch(target, { method = 'GET', headers = {}, body = null, signal } = {}) {
  return new Promise((resolve, reject) => {
    const lib = target.protocol === 'https:' ? httpsRequest : httpRequest;
    const addresses = target.addresses?.length ? target.addresses : [target.address];
    // Pin Node's DNS lookup to the addresses validatePublicUrl() approved.
    const lookup = (_hostname, opts, cb) => {
      if (opts && opts.all) {
        cb(null, addresses.map((address) => ({ address, family: isIP(address) })));
      } else {
        cb(null, addresses[0], isIP(addresses[0]));
      }
    };
    const outHeaders = {
      'user-agent': UA,
      accept: '*/*',
      'accept-language': 'en-US,en;q=0.9',
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    };
    const req = lib(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        path: target.path,
        method,
        headers: outHeaders,
        lookup,
      },
      (res) => resolve(res),
    );
    req.setTimeout(TIMEOUT_MS, () =>
      req.destroy(Object.assign(new Error('upstream timed out'), { code: 'ETIMEDOUT' })),
    );
    if (signal) {
      const abort = () => req.destroy(Object.assign(new Error('upstream timed out'), { code: 'ETIMEDOUT' }));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
    req.on('error', reject);
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

async function nodeFetch(target, opts = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const upstream = await rawFetch(target, { ...opts, signal: controller.signal });
    const chunks = [];
    let received = 0;
    for await (const chunk of upstream) {
      received += chunk.length;
      if (received > MAX_BYTES) {
        upstream.destroy();
        throw Object.assign(new Error('response too large'), { code: 'ETOOLARGE' });
      }
      chunks.push(chunk);
    }
    const location = upstream.headers.location;
    let redirectUrl = '';
    if (location) {
      try {
        redirectUrl = new URL(location, target.url).toString();
      } catch {
        redirectUrl = '';
      }
    }
    return {
      status: upstream.statusCode,
      type: upstream.headers['content-type'] || 'application/octet-stream',
      body: Buffer.concat(chunks),
      redirectUrl,
      isCurl: false,
    };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function detectCurl() {
  if (hasCurl === null) {
    try {
      await execFileAsync('curl', ['--version']);
      hasCurl = true;
    } catch {
      hasCurl = false;
    }
  }
  return hasCurl;
}

async function fetchUpstreamOnce(target, opts) {
  if (await detectCurl()) return curlFetch(target, opts);
  return nodeFetch(target, opts);
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_CROSS_ORIGIN_HEADERS = new Set(['authorization', 'proxy-authorization', 'x-api-key']);

/**
 * Fetch a public URL, validating the initial target and every redirect hop.
 * @param {string} targetUrl
 * @param {{ method?: 'GET'|'POST', headers?: Record<string,string>, body?: string|null }} opts
 */
export async function fetchUpstream(targetUrl, opts = {}) {
  let current = String(targetUrl);
  let method = opts.method === 'POST' ? 'POST' : 'GET';
  let body = method === 'POST' && opts.body !== undefined ? opts.body : null;
  let headers = { ...(opts.headers || {}) };

  for (let hops = 0; ; hops++) {
    const target = await validatePublicUrl(current);
    const res = await fetchUpstreamOnce(target, { method, headers, body });
    if (!REDIRECT_STATUSES.has(res.status) || !res.redirectUrl) return res;
    if (hops >= MAX_REDIRECTS) {
      throw Object.assign(new Error('too many redirects'), { code: 'EREDIRECT' });
    }
    let next;
    try {
      next = new URL(res.redirectUrl, target.url);
    } catch {
      throw new UrlGuardError('EBADURL', 'invalid redirect URL');
    }
    // Do not forward API credentials across origins on redirect.
    if (next.origin !== new URL(target.url).origin) {
      headers = Object.fromEntries(
        Object.entries(headers).filter(([k]) => !SENSITIVE_CROSS_ORIGIN_HEADERS.has(k.toLowerCase())),
      );
    }
    // 303 always switches to GET; 301/302 do the same for POST (browser/curl behavior).
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      method = 'GET';
      body = null;
    }
    current = next.toString();
  }
}

// Apply CORS + sandbox headers to every response (including error paths) so
// the sandboxed iframe can read status + body, and so proxied documents
// (HTML/SVG/JS) can never execute as the app's origin.
proxyRouter.use((_req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Proxy-Url');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

proxyRouter.options('/', (_req, res) => {
  res.status(204).end();
});

proxyRouter.use(
  createRateLimiter({
    windowMs: RATE_WINDOW_MS,
    max: RATE_MAX,
    message: 'too many proxy requests — try again shortly',
  }),
);

async function handleProxy(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const url = String(body.url ?? req.query.url ?? '');
  let target;
  try {
    target = new URL(url);
  } catch {
    return res.status(400).json({ error: 'url must be a valid absolute URL' });
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return res.status(400).json({ error: 'only http(s) URLs are allowed' });
  }

  const headers = sanitizeRequestHeaders(body.headers);
  const method = body.method === 'POST' ? 'POST' : 'GET';
  const payload = method === 'POST' && typeof body.data === 'string' ? body.data : null;
  if (method === 'POST' && payload !== null && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'text/plain';
  }

  try {
    const upstream = await fetchUpstream(target.toString(), { method, headers, body: payload });
    res.setHeader('X-Proxy-Status', String(upstream.status));
    res.setHeader('X-Proxy-Length', String(upstream.body.length));
    res.setHeader('Content-Type', upstream.type || 'application/octet-stream');
    res.status(upstream.status);
    res.send(upstream.body);
  } catch (err) {
    const code = err && err.code;
    if (code === 'EHOSTBLOCKED' || code === 'EDNS') {
      return res.status(403).json({ error: 'host not allowed' });
    }
    if (code === 'EBADURL') {
      return res.status(400).json({ error: 'only http(s) URLs are allowed' });
    }
    if (code === 'ETOOLARGE') {
      return res.status(413).json({ error: 'response too large' });
    }
    if (code === 'EREDIRECT') {
      return res.status(502).json({ error: 'too many redirects' });
    }
    // Don't leak curl/network internals to callers; log for operators.
    console.error('[proxy] upstream failed:', (err && err.message) || err);
    return res.status(502).json({ error: 'upstream request failed' });
  }
}

proxyRouter.get('/', handleProxy);
proxyRouter.post('/', handleProxy);
