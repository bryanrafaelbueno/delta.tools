import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { isPrivateIp, validatePublicUrl } from '../src/url-guard.js';
import { isAllowedIconUrl, parseAllowedIconUrl, isSafeSvg, isSvgDocument, findUnsafeSvgReason } from '../src/icon-policy.js';
import { validatePlugin } from '../src/plugin-validation.js';
import { createRateLimiter } from '../src/rate-limit.js';
import { curlFetch } from '../src/routes/proxy.js';

// ---------------------------------------------------------------------------
// URL guard (SSRF protection)
// ---------------------------------------------------------------------------

test('isPrivateIp blocks private/loopback/reserved IPv4 and IPv6', () => {
  const blocked = [
    '127.0.0.1', '127.1.2.3', '10.0.0.1', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '198.18.0.1',
    '192.0.2.1', '198.51.100.1', '203.0.113.9', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254',
    'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2001:db8::1',
    '64:ff9b::7f00:1', '2002:7f00:0001::1', 'not-an-ip', '',
  ];
  for (const ip of blocked) assert.equal(isPrivateIp(ip), true, `expected blocked: ${ip}`);
});

test('isPrivateIp allows public IPv4 and IPv6 addresses', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '2606:2800:220:1:248:1893:25c8:1946']) {
    assert.equal(isPrivateIp(ip), false, `expected public: ${ip}`);
  }
});

test('validatePublicUrl rejects non-http schemes, credentials and localhost names', async () => {
  await assert.rejects(validatePublicUrl('file:///etc/passwd'), (e) => e.code === 'EBADURL');
  await assert.rejects(validatePublicUrl('gopher://example.com/'), (e) => e.code === 'EBADURL');
  await assert.rejects(validatePublicUrl('data:text/html,<script>alert(1)</script>'), (e) => e.code === 'EBADURL');
  await assert.rejects(validatePublicUrl('not a url'), (e) => e.code === 'EBADURL');
  await assert.rejects(validatePublicUrl('http://user:pass@example.com/'), (e) => e.code === 'EHOSTBLOCKED');
  await assert.rejects(validatePublicUrl('http://localhost/'), (e) => e.code === 'EHOSTBLOCKED');
  await assert.rejects(validatePublicUrl('http://foo.localhost/'), (e) => e.code === 'EHOSTBLOCKED');
  await assert.rejects(validatePublicUrl('http://metadata.google.internal/'), (e) => e.code === 'EHOSTBLOCKED');
});

test('validatePublicUrl blocks literal private IPv4/IPv6 and IPv4-mapped IPv6', async () => {
  for (const url of [
    'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://10.0.0.1/',
    'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:7f00:1]/', 'http://[fe80::1]/', 'http://[fc00::1]/',
  ]) {
    await assert.rejects(validatePublicUrl(url), (e) => e.code === 'EHOSTBLOCKED', `expected blocked: ${url}`);
  }
});

test('validatePublicUrl resolves hostnames and rejects private DNS answers (incl. mixed answers)', async () => {
  const privateLookup = async () => [{ address: '127.0.0.1', family: 4 }];
  await assert.rejects(validatePublicUrl('http://localtest.me/', { lookup: privateLookup }), (e) => e.code === 'EHOSTBLOCKED');

  const mixedLookup = async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '10.0.0.5', family: 4 },
  ];
  await assert.rejects(validatePublicUrl('http://mixed.example/', { lookup: mixedLookup }), (e) => e.code === 'EHOSTBLOCKED');

  const failingLookup = async () => {
    throw new Error('ENOTFOUND');
  };
  await assert.rejects(validatePublicUrl('http://nx.example/', { lookup: failingLookup }), (e) => e.code === 'EDNS');
});

test('validatePublicUrl returns resolved address/port/path for public targets', async () => {
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const info = await validatePublicUrl('https://example.com:8443/path?x=1', { lookup: publicLookup });
  assert.equal(info.address, '93.184.216.34');
  assert.equal(info.addresses[0], '93.184.216.34');
  assert.equal(info.hostname, 'example.com');
  assert.equal(info.port, '8443');
  assert.equal(info.path, '/path?x=1');
  assert.equal(info.url, 'https://example.com:8443/path?x=1');
  assert.equal(info.isLiteralIp, false);

  const v6 = await validatePublicUrl('http://[2606:4700:4700::1111]/');
  assert.equal(v6.address, '2606:4700:4700::1111');
  assert.equal(v6.port, '80');
  assert.equal(v6.isLiteralIp, true);
});

// ---------------------------------------------------------------------------
// curl argument / file-read regression (the @file bug)
// ---------------------------------------------------------------------------

async function withLocalServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    return await fn(port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function localTarget(port, path = '/echo') {
  return {
    url: `http://127.0.0.1:${port}${path}`,
    protocol: 'http:',
    hostname: '127.0.0.1',
    port: String(port),
    path,
    address: '127.0.0.1',
    addresses: ['127.0.0.1'],
    isLiteralIp: true,
  };
}

test('curlFetch sends a body starting with @ literally (never reads local files)', async () => {
  let received = null;
  await withLocalServer(
    (req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        received = Buffer.concat(chunks).toString('utf8');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true }));
      });
    },
    async (port) => {
      const res = await curlFetch(localTarget(port), { method: 'POST', headers: {}, body: '@/etc/hostname' });
      assert.equal(res.status, 200);
      assert.equal(received, '@/etc/hostname');
    },
  );
  // Also make sure a sentinel file is not read if it does exist on disk.
  assert.notEqual(received, '');
});

test('curlFetch is binary-safe and does not follow redirects automatically', async () => {
  const binary = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x80, 0x7f]);
  await withLocalServer(
    (req, res) => {
      if (req.url === '/redirect') {
        res.statusCode = 302;
        res.setHeader('Location', '/binary');
        res.end();
        return;
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.end(binary);
    },
    async (port) => {
      const ok = await curlFetch(localTarget(port, '/binary'));
      assert.equal(ok.status, 200);
      assert.deepEqual(ok.body, binary);

      const redirect = await curlFetch(localTarget(port, '/redirect'));
      assert.equal(redirect.status, 302);
      assert.match(redirect.redirectUrl, /\/binary$/);
    },
  );
});

// ---------------------------------------------------------------------------
// Icon policy
// ---------------------------------------------------------------------------

test('icon allowlist accepts only exact app endpoints', () => {
  const allowed = [
    'https://api.svgl.app',
    'https://api.svgl.app/',
    'https://api.svgl.app/categories',
    'https://api.svgl.app/svg/devin.svg',
    'https://api.iconify.design/mdi/puzzle.svg?color=%2300d4aa',
    'https://thesvg.org/icons/foo/default.svg',
    'https://svgl.app/library/devin.svg',
    'https://cdn.jsdelivr.net/gh/glincker/thesvg@main/src/data/icons.json',
  ];
  for (const u of allowed) assert.equal(isAllowedIconUrl(u), true, `expected allowed: ${u}`);

  const blocked = [
    'https://cdn.jsdelivr.net/gh/attacker/repo/x.svg',
    'https://cdn.jsdelivr.net/gh/attacker/repo/xss.html',
    'https://cdn.jsdelivr.net/gh/glincker/thesvg@evil/src/data/icons.json',
    'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14/index.html',
    'https://api.svgl.app.evil.com/svg/x.svg',
    'https://api.svgl.app@evil.com/svg/x.svg',
    'https://api.svgl.app:8443/svg/x.svg',
    'http://api.svgl.app/svg/x.svg',
    'https://api.svgl.app/other/path.svg',
    'https://api.iconify.design/mdi/puzzle.html',
    'https://api.iconify.design/../../evil.svg',
    'https://thesvg.org/../../evil.svg',
    'https://evil.com/x.svg',
    'data:image/svg+xml;base64,PHN2Zy8+',
    'not a url',
  ];
  for (const u of blocked) assert.equal(isAllowedIconUrl(u), false, `expected blocked: ${u}`);
  assert.equal(parseAllowedIconUrl('https://api.svgl.app/svg/devin.svg').hostname, 'api.svgl.app');
});

test('SVG validation rejects active content', () => {
  const safe = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M1 8h14"/></svg>';
  assert.equal(isSvgDocument(safe), true);
  assert.equal(isSafeSvg(safe), true);

  const xssPayload = `<?xml version="1.0"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`;
  assert.equal(isSvgDocument(xssPayload), true);
  assert.equal(isSafeSvg(xssPayload), false);
  assert.match(findUnsafeSvgReason(xssPayload), /script/);

  for (const bad of [
    '<svg onload="alert(1)"></svg>',
    '<svg><rect onmouseover="alert(1)"/></svg>',
    '<svg><foreignObject><body>x</body></foreignObject></svg>',
    '<svg><a href="javascript:alert(1)"><rect/></a></svg>',
    '<svg><iframe src="https://evil"></iframe></svg>',
    '<svg><use href="https://evil/x.svg#a"/></svg>',
    '<svg><style>rect{background:expression(alert(1))}</style></svg>',
  ]) {
    assert.equal(isSafeSvg(bad), false, `expected unsafe: ${bad.slice(0, 40)}`);
  }

  // Non-SVG documents (HTML/JSON) must be rejected too.
  for (const notSvg of ['<!doctype html><html><body>hi</body></html>', '{"a":1}', '', '<!-- c --><html></html>']) {
    assert.equal(isSvgDocument(notSvg), false);
    assert.equal(isSafeSvg(notSvg), false);
  }
});

// ---------------------------------------------------------------------------
// Plugin metadata validation
// ---------------------------------------------------------------------------

const basePlugin = {
  id: 'com.example.tool',
  name: 'Example Tool',
  version: '1.0.0',
  description: 'A perfectly normal converter.',
  icon: 'https://api.iconify.design/mdi/puzzle.svg?color=%2300d4aa',
  iconColor: '#00d4aa',
  inputs: ['txt'],
  outputs: ['json'],
  entry: 'return { convert: async (input) => input.data };',
};

test('validatePlugin accepts valid manifests and safe icon formats', () => {
  assert.equal(validatePlugin(basePlugin), null);
  assert.equal(validatePlugin({ ...basePlugin, icon: undefined, iconColor: undefined }), null);
  assert.equal(
    validatePlugin({ ...basePlugin, icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=' }),
    null,
  );
});

test('validatePlugin rejects malformed, oversized and unsafe metadata', () => {
  const cases = [
    { ...basePlugin, id: 'Bad_ID' },
    { ...basePlugin, name: 'x' },
    { ...basePlugin, name: 'x'.repeat(61) },
    { ...basePlugin, version: 'x'.repeat(33) },
    { ...basePlugin, description: 'x'.repeat(1001) },
    { ...basePlugin, description: '   ' },
    { ...basePlugin, icon: 'javascript:alert(1)' },
    { ...basePlugin, icon: 'data:image/svg+xml,<svg onload=alert(1)>' },
    { ...basePlugin, icon: 'https://example.com/a.svg" onerror="alert(1)' },
    { ...basePlugin, icon: 'x'.repeat(20001) },
    { ...basePlugin, iconColor: 'red' },
    { ...basePlugin, iconColor: '#fff" onmouseover="x' },
    { ...basePlugin, inputs: [] },
    { ...basePlugin, inputs: ['TXT'] },
    { ...basePlugin, inputs: Array.from({ length: 25 }, () => 'txt') },
    { ...basePlugin, outputs: ['x'.repeat(9)] },
    { ...basePlugin, entry: '' },
    { ...basePlugin, entry: 'x'.repeat(200_001) },
  ];
  for (const manifest of cases) assert.notEqual(validatePlugin(manifest), null);
});

// ---------------------------------------------------------------------------
// Rate limiter
// ---------------------------------------------------------------------------

test('createRateLimiter rejects requests over the limit and sets Retry-After', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2, key: () => 'k' });
  const req = { headers: {}, ip: '127.0.0.1' };
  let nextCount = 0;
  const makeRes = (state) => ({
    setHeader: (k, v) => {
      state.headers[k] = v;
    },
    status: (code) => {
      state.status = code;
      return { json: (body) => (state.body = body) };
    },
  });
  for (let i = 0; i < 2; i++) {
    const state = { headers: {}, status: 0 };
    limiter(req, makeRes(state), () => nextCount++);
    assert.equal(state.status, 0);
  }
  const state = { headers: {}, status: 0 };
  limiter(req, makeRes(state), () => nextCount++);
  assert.equal(nextCount, 2);
  assert.equal(state.status, 429);
  assert.ok(Number(state.headers['Retry-After']) >= 1);
});
