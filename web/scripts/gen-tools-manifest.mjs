// Generates shared/tools-manifest.json by loading the real converter
// registrations through Vite SSR (single source of truth — no duplication).
// Used by both the web app and the Express server for SEO: per-page titles,
// descriptions, JSON-LD, sitemap.xml and robots.txt.
import { createServer } from 'vite';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname as pathDirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = fileURLToPath(new URL('..', import.meta.url));
const outFile = fileURLToPath(new URL('../../shared/tools-manifest.json', import.meta.url));

const SITE_NAME = 'Delta.tools';
export const CATEGORY_LABELS = {
  image: 'Image',
  audio: 'Audio',
  video: 'Video',
  document: 'Document',
  archive: 'Archive',
  text: 'Text',
  other: 'Plugins',
};

function seoTitle(def) {
  return `${def.name} — Free Online Converter | ${SITE_NAME}`;
}

function seoDescription(def) {
  return `${def.description}. Free and 100% private — your files never leave your device. No upload, no sign-up.`;
}

const vite = await createServer({
  root: webRoot,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
try {
  const converters = await vite.ssrLoadModule('/src/converters/index.ts');
  const registryMod = await vite.ssrLoadModule('/src/converters/registry.ts');
  converters.registerBuiltinConverters();
  const tools = registryMod.registry
    .all()
    .map(({ def }) => ({
      id: def.id,
      name: def.name,
      description: def.description,
      category: def.category,
      from: def.from,
      to: def.to,
      seoTitle: seoTitle(def),
      seoDescription: seoDescription(def),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const categories = [...new Set(tools.map((t) => t.category))]
    .filter((c) => c !== 'other')
    .sort()
    .map((id) => ({ id, label: CATEGORY_LABELS[id] ?? id }));
  mkdirSync(pathDirname(outFile), { recursive: true });
  writeFileSync(
    outFile,
    JSON.stringify({ generatedAt: new Date().toISOString(), siteName: SITE_NAME, categories, tools }, null, 2) + '\n',
  );
  console.log(`tools manifest written: ${tools.length} tools -> ${outFile}`);
} finally {
  await vite.close();
}
