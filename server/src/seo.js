// SEO plumbing served by Express: robots.txt, sitemap.xml and per-route
// meta tag injection into index.html so crawlers get real titles,
// descriptions, canonicals and JSON-LD without executing JavaScript.
// Tool data comes from shared/tools-manifest.json (generated from the actual
// converter registry — see web/scripts/gen-tools-manifest.mjs).
import { readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const SITE_URL = 'https://deltatools.vercel.app';

function findManifest() {
  const candidates = [
    join(__dirname, '..', '..', 'shared', 'tools-manifest.json'),
    join(__dirname, '..', '..', '..', 'shared', 'tools-manifest.json'),
  ];
  return candidates.find((p) => existsSync(p));
}

const manifestPath = findManifest();
let manifest = { tools: [], categories: [], generatedAt: new Date().toISOString() };
if (manifestPath) {
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    console.error('SEO: failed to parse tools manifest:', err.message);
  }
} else {
  console.warn('SEO: tools manifest not found — run npm run gen:manifest');
}

const TOOLS = new Map(manifest.tools.map((t) => [t.id, t]));
const CATEGORY_LABELS = Object.fromEntries(manifest.categories.map((c) => [c.id, c.label]));

const DEFAULT_TITLE = `${manifest.siteName ?? 'Delta.tools'} — Free Private File Converter (Images, Audio, Video, PDF & More)`;
const DEFAULT_DESCRIPTION =
  'Convert images, audio, video, PDFs, archives and text right in your browser. Free, open source and 100% private — files never leave your device.';
const MARKETPLACE_TITLE = `Plugin Marketplace — Extend ${manifest.siteName ?? 'Delta.tools'} | ${manifest.siteName ?? 'Delta.tools'}`;
const MARKETPLACE_DESCRIPTION =
  'Browse and install community plugins for Delta.tools: more formats, more conversions, all running privately in your browser.';

const NOINDEX_PREFIXES = ['/tools', '/manage', '/settings', '/auth', '/profile', '/moderation', '/plugin'];

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function seoForPath(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/';
  let title = DEFAULT_TITLE;
  let description = DEFAULT_DESCRIPTION;
  let canonical = path;
  let robots = 'index, follow';
  let jsonLd = null;

  if (path === '/' || path === '') {
    canonical = '/';
    jsonLd = {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'Delta.tools',
      url: SITE_URL,
      description: DEFAULT_DESCRIPTION,
      publisher: { '@type': 'Organization', name: 'Delta.tools', url: SITE_URL },
    };
    return { title, description, canonical, robots, jsonLd };
  }

  if (NOINDEX_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) {
    robots = 'noindex, follow';
    return { title, description, canonical, robots, jsonLd };
  }

  const toolMatch = path.match(/^\/(tool|recent)\/([\w.-]+)$/);
  if (toolMatch) {
    // /recent/x, /tool/recent-x and /tool/x all render the same tool page.
    const id = toolMatch[2].replace(/^recent-/, '');
    const tool = TOOLS.get(id);
    if (tool) {
      title = tool.seoTitle;
      description = tool.seoDescription;
      canonical = `/tool/${id}`;
      jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        name: `${tool.name} Converter`,
        url: `${SITE_URL}/tool/${tool.id}`,
        description: tool.seoDescription,
        applicationCategory: 'UtilitiesApplication',
        operatingSystem: 'Any (browser-based)',
        browserRequirements: 'Requires a modern browser with JavaScript enabled',
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        featureList: [
          `${tool.name} conversion`,
          'No file uploads — processing happens on your device',
          'Free, no sign-up required',
        ],
        publisher: { '@type': 'Organization', name: 'Delta.tools', url: SITE_URL },
      };
    } else {
      robots = 'noindex, follow'; // unknown tool id → soft-404 guard
    }
    return { title, description, canonical, robots, jsonLd };
  }

  const browseMatch = path.match(/^\/browse\/?([\w-]*)$/);
  if (browseMatch) {
    const cat = browseMatch[1];
    if (cat && CATEGORY_LABELS[cat]) {
      const label = CATEGORY_LABELS[cat];
      title = `${label} Conversion Tools — Free Online | Delta.tools`;
      description = `Free online ${label.toLowerCase()} converters that run entirely in your browser. No uploads, no sign-up — 100% private.`;
      jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: title,
        url: `${SITE_URL}${path}`,
        description,
      };
    } else if (!cat) {
      title = `All Conversion Tools A–Z | Delta.tools`;
      description =
        'Every Delta.tools converter in one place: image, audio, video, PDF, archive and text tools — free and fully private in your browser.';
    }
    return { title, description, canonical, robots, jsonLd };
  }

  if (path === '/marketplace') {
    title = MARKETPLACE_TITLE;
    description = MARKETPLACE_DESCRIPTION;
    return { title, description, canonical, robots, jsonLd };
  }

  return { title, description, canonical, robots, jsonLd };
}

function injectMeta(html, { title, description, canonical, robots, jsonLd }) {
  const url = `${SITE_URL}${canonical}`;
  let out = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`);

  const setMeta = (attr, key, content) => {
    const re = new RegExp(`<meta ${attr}="${key}" content="[^"]*"\\s*/?>`);
    if (re.test(out)) {
      out = out.replace(re, `<meta ${attr}="${key}" content="${esc(content)}" />`);
    } else {
      out = out.replace('</head>', `  <meta ${attr}="${key}" content="${esc(content)}" />\n  </head>`);
    }
  };

  setMeta('name', 'description', description);
  setMeta('name', 'robots', robots);
  setMeta('property', 'og:title', title);
  setMeta('property', 'og:description', description);
  setMeta('property', 'og:url', url);
  setMeta('name', 'twitter:title', title);
  setMeta('name', 'twitter:description', description);

  const canonicalRe = /<link rel="canonical" href="[^"]*"\s*\/?>/;
  if (canonicalRe.test(out)) {
    out = out.replace(canonicalRe, `<link rel="canonical" href="${esc(url)}" />`);
  } else {
    out = out.replace('</head>', `  <link rel="canonical" href="${esc(url)}" />\n  </head>`);
  }

  if (jsonLd) {
    out = out.replace('</head>', `  <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>\n  </head>`);
  }
  return out;
}

const ASSET_EXT = /\.[\w]+$/;
// SPA routes whose parameter may contain dots (e.g. reverse-domain plugin ids
// like /plugin/com.example.tool) — these must never be treated as assets.
const ROUTE_PREFIXES = ['/plugin/', '/tool/', '/recent/', '/browse/'];

export function seoHtmlMiddleware(webDist) {
  const templatePath = join(webDist, 'index.html');
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    // Browsers/crawlers ask for text/html; curl and friends send */*.
    const accept = req.headers.accept || '*/*';
    if (!accept.includes('text/html') && !accept.includes('*/*')) return next();
    // Never inject into asset-like paths that missed static (e.g. /foo.js),
    // except for SPA routes whose parameter contains dots.
    const path = req.path.split('?')[0];
    const isSpaRoute = ROUTE_PREFIXES.some((p) => path.startsWith(p));
    if (path !== '/' && !isSpaRoute && ASSET_EXT.test(path)) return next();
    let html;
    try {
      html = readFileSync(templatePath, 'utf8');
    } catch {
      return next();
    }
    res.type('html').send(injectMeta(html, seoForPath(path)));
  };
}

export function robotsHandler(_req, res) {
  res.type('text/plain').send(
    [
      'User-agent: *',
      'Allow: /',
      'Disallow: /api/',
      '',
      `Sitemap: ${SITE_URL}/sitemap.xml`,
      '',
    ].join('\n'),
  );
}

export function sitemapHandler(_req, res) {
  const lastmod = (manifest.generatedAt || new Date().toISOString()).slice(0, 10);
  const urls = [
    { loc: '/', priority: '1.0' },
    { loc: '/marketplace', priority: '0.6' },
    { loc: '/browse', priority: '0.7' },
    ...manifest.categories.map((c) => ({ loc: `/browse/${c.id}`, priority: '0.7' })),
    ...manifest.tools.map((t) => ({ loc: `/tool/${t.id}`, priority: '0.8' })),
  ];
  const body = urls
    .map(
      (u) =>
        `  <url><loc>${esc(`${SITE_URL}${u.loc}`)}</loc><lastmod>${lastmod}</lastmod><changefreq>weekly</changefreq><priority>${u.priority}</priority></url>`,
    )
    .join('\n');
  res
    .type('application/xml')
    .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`);
}
