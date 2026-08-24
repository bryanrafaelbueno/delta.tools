import type { Route } from './router';
import { routePath } from './router';
import { registry } from './converters/registry';
import { CATEGORIES, type Category } from './types';
import manifest from '../../shared/tools-manifest.json';

export const SITE_URL = 'https://deltatools.vercel.app';
export const SITE_NAME = 'Delta.tools';

const DEFAULT_TITLE = `${SITE_NAME} — Free Private File Converter (Images, Audio, Video, PDF & More)`;
const DEFAULT_DESCRIPTION =
  'Convert images, audio, video, PDFs, archives and text right in your browser. Free, open source and 100% private — files never leave your device.';
const MARKETPLACE_TITLE = `Plugin Marketplace — Extend ${SITE_NAME} | ${SITE_NAME}`;
const MARKETPLACE_DESCRIPTION =
  'Browse and install community plugins for Delta.tools: more formats, more conversions, all running privately in your browser.';

interface ToolMeta {
  id: string;
  name: string;
  description: string;
  category: Category;
  seoTitle: string;
  seoDescription: string;
}

const TOOLS = new Map<string, ToolMeta>((manifest.tools as ToolMeta[]).map((t) => [t.id, t]));

function upsertMeta(attr: 'name' | 'property', key: string, content: string): void {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonical(path: string): void {
  let el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!el) {
    el = document.createElement('link');
    el.rel = 'canonical';
    document.head.appendChild(el);
  }
  el.href = `${SITE_URL}${path === '/' ? '/' : path}`;
}

function setJsonLd(id: string, data: unknown): void {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement('script');
    el.id = id;
    (el as HTMLScriptElement).type = 'application/ld+json';
    document.head.appendChild(el);
  }
  el.textContent = JSON.stringify(data);
}

export function webAppJsonLd(tool: ToolMeta): unknown {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: tool.seoTitle.replace(` | ${SITE_NAME}`, ''),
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
    publisher: { '@type': 'Organization', name: SITE_NAME, url: SITE_URL },
  };
}

// Pages that are private app screens or thin dynamic content: keep them out
// of the index so crawl budget goes to the public tool pages.
const NOINDEX_ROUTES: ReadonlySet<Route['name']> = new Set([
  'tools',
  'settings',
  'auth',
  'profile',
  'moderation',
  'plugin',
]);

export function applySeo(route: Route): void {
  const path = routePath(route);
  let title = DEFAULT_TITLE;
  let description = DEFAULT_DESCRIPTION;
  let canonical = path;
  let jsonLd: unknown = null;
  let noindex = false;

  switch (route.name) {
    case 'home':
      jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        name: SITE_NAME,
        url: SITE_URL,
        description: DEFAULT_DESCRIPTION,
        publisher: { '@type': 'Organization', name: SITE_NAME, url: SITE_URL },
      };
      break;
    case 'tool':
    case 'recent': {
      const id = route.name === 'recent' ? route.id.replace(/^recent-/, '') : route.id;
      const tool = TOOLS.get(id) ?? registry.get(id)?.def;
      if (tool) {
        const known = TOOLS.get(id);
        const meta: ToolMeta =
          known ?? {
            id,
            name: tool.name,
            description: tool.description,
            category: tool.category,
            seoTitle: `${tool.name} — Free Online Converter | ${SITE_NAME}`,
            seoDescription: `${tool.description}. Free and 100% private — your files never leave your device.`,
          };
        title = meta.seoTitle;
        description = meta.seoDescription;
        // "recent-x" is the same tool page — canonical points at /tool/x.
        canonical = `/tool/${id}`;
        jsonLd = webAppJsonLd(meta);
      } else {
        noindex = true; // unknown tool → avoid a soft-404 in the index
      }
      break;
    }
    case 'browse':
      if (route.category && CATEGORIES[route.category as Category]) {
        const cat = CATEGORIES[route.category as Category];
        title = `${cat.label} Conversion Tools — Free Online | ${SITE_NAME}`;
        description = `Free online ${cat.label.toLowerCase()} converters that run entirely in your browser. No uploads, no sign-up — 100% private.`;
        jsonLd = {
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: title,
          url: `${SITE_URL}${path}`,
          description,
        };
      } else {
        title = `All Conversion Tools A–Z | ${SITE_NAME}`;
        description =
          'Every Delta.tools converter in one place: image, audio, video, PDF, archive and text tools — free and fully private in your browser.';
      }
      break;
    case 'marketplace':
      title = MARKETPLACE_TITLE;
      description = MARKETPLACE_DESCRIPTION;
      break;
    default:
      if (NOINDEX_ROUTES.has(route.name)) noindex = true;
      break;
  }

  document.title = title;
  upsertMeta('name', 'description', description);
  upsertCanonical(canonical);
  upsertMeta('name', 'robots', noindex ? 'noindex, follow' : 'index, follow');
  upsertMeta('property', 'og:title', title);
  upsertMeta('property', 'og:description', description);
  upsertMeta('property', 'og:url', `${SITE_URL}${canonical}`);
  upsertMeta('name', 'twitter:title', title);
  upsertMeta('name', 'twitter:description', description);
  setJsonLd('ld-route', jsonLd);
}
