import { registry } from './registry';
import { toResult } from './helpers';
import { canvasToBlob } from './image';
import { svgIconForExt } from '../ui/svg-icons';
import type { ConvertInput } from '../types';

// SVG is decoded through an <img> element instead of createImageBitmap():
// browsers only rasterize SVG through the HTML image pipeline, and loading it
// as an image keeps embedded scripts from running. External references are
// blocked in SVG-as-image mode; if a file still taints the canvas, toBlob()
// fails and we surface a clear error.

const SVG_TARGETS: { to: string; mime: string; quality?: number; background?: string }[] = [
  { to: 'png', mime: 'image/png' },
  { to: 'jpg', mime: 'image/jpeg', quality: 0.92, background: '#ffffff' },
  { to: 'jpeg', mime: 'image/jpeg', quality: 0.92, background: '#ffffff' },
  { to: 'webp', mime: 'image/webp' },
];

// Browsers cap canvas dimensions (and mobile scales them down hard), so clamp
// very large SVGs while keeping their aspect ratio.
const MAX_SIDE = 8192;
// Default raster resolution for SVGs that don't declare an absolute pixel
// size (viewBox-only icons/logos, percentages, font-relative units). viewBox
// values are arbitrary user units, not pixels: using them directly produced
// tiny outputs such as a 24x24 PNG for an icon with viewBox="0 0 24 24".
const FALLBACK_SIZE = 1024;

// Absolute CSS length units expressed in CSS pixels (1in = 96px). Relative
// units (%, em, rem, ex, ch, vw, vh, ...) depend on the context the SVG is
// embedded in, so they are not treated as intrinsic pixel dimensions.
const UNIT_TO_PX: Record<string, number> = {
  '': 1,
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
  pt: 96 / 72,
  pc: 16,
};

interface SvgSource {
  image: HTMLImageElement;
  url: string;
  width: number;
  height: number;
}

interface Size {
  width: number;
  height: number;
}

interface SvgInfo {
  doc: Document;
  root: Element;
  width: number | null;
  height: number | null;
  viewBox: Size | null;
}

// Parses an SVG width/height attribute (number + optional CSS unit) into CSS
// pixels. Returns null for relative units, missing values and non-positive
// numbers.
function parseAbsoluteLength(value: string | null): number | null {
  if (!value) return null;
  const m = value.trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z]*)$/i);
  if (!m) return null;
  const unit = m[2].toLowerCase();
  if (!Object.hasOwn(UNIT_TO_PX, unit)) return null;
  const px = Number(m[1]) * UNIT_TO_PX[unit];
  return Number.isFinite(px) && px > 0 ? px : null;
}

// The viewBox only defines a coordinate system, so its width/height are used
// as an aspect ratio (and as a base size when the SVG has no absolute
// dimensions of its own).
function parseViewBox(value: string | null): Size | null {
  if (!value) return null;
  const parts = value.trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || !parts.every(Number.isFinite)) return null;
  const width = parts[2];
  const height = parts[3];
  return width > 0 && height > 0 ? { width, height } : null;
}

// Small SVGs (icons are commonly 16-32 user units) still deserve a usable,
// crisp raster output: scale up to FALLBACK_SIZE on the longest side, but
// never shrink SVGs that are already larger than that.
function fitFallback(width: number, height: number): Size {
  const longest = Math.max(width, height);
  const scale = longest < FALLBACK_SIZE ? FALLBACK_SIZE / longest : 1;
  return { width: width * scale, height: height * scale };
}

function fallbackSize(naturalWidth: number, naturalHeight: number): Size {
  return naturalWidth > 0 && naturalHeight > 0
    ? fitFallback(naturalWidth, naturalHeight)
    : { width: FALLBACK_SIZE, height: FALLBACK_SIZE };
}

function parseSvg(input: ConvertInput): SvgInfo | null {
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(input.data), 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg') return null;
  return {
    doc,
    root,
    width: parseAbsoluteLength(root.getAttribute('width')),
    height: parseAbsoluteLength(root.getAttribute('height')),
    viewBox: parseViewBox(root.getAttribute('viewBox')),
  };
}

// Target size when it can be derived from the markup alone; null when the
// browser's natural dimensions are needed to fill a missing side.
function markupSize(info: SvgInfo): Size | null {
  const { width, height, viewBox } = info;
  if (width && height) return { width, height };

  if (viewBox) {
    const ratio = viewBox.width / viewBox.height;
    if (width) return { width, height: width / ratio };
    if (height) return { width: height * ratio, height };
    return fitFallback(viewBox.width, viewBox.height);
  }
  return null;
}

function naturalSize(
  info: SvgInfo | null,
  naturalWidth: number,
  naturalHeight: number,
): Size {
  if (!info) return fallbackSize(naturalWidth, naturalHeight);
  const fromMarkup = markupSize(info);
  if (fromMarkup) return fromMarkup;

  // No viewBox to infer an aspect ratio from: keep an absolute side when the
  // file declared one and let the browser's natural dimensions fill the other.
  // With neither, the browser's natural size is the default SVG viewport.
  const { width, height } = info;
  if (width || height) {
    return {
      width: width ?? (naturalWidth > 0 ? naturalWidth : FALLBACK_SIZE),
      height: height ?? (naturalHeight > 0 ? naturalHeight : FALLBACK_SIZE),
    };
  }
  return fallbackSize(naturalWidth, naturalHeight);
}

// Rewrites the root <svg> so the browser rasterizes the document itself at
// the exact target pixel size. Relying on drawImage() to scale an SVG <img>
// is not portable: Firefox reports the default 300x150 object size as the
// natural size of SVGs without width/height (even with a square viewBox), so
// stretching that bitmap to the target size distorts the artwork.
function sizedSvgBlob(info: SvgInfo, width: number, height: number, viewport: Size | null): Blob {
  const { doc, root } = info;
  if (viewport) {
    // Without a viewBox, user units are CSS pixels and changing width/height
    // does not scale the artwork. Map the original viewport through a viewBox
    // so scaling (up or down) stays uniform.
    root.setAttribute('viewBox', `0 0 ${viewport.width} ${viewport.height}`);
  }
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  let markup = new XMLSerializer().serializeToString(doc);
  if (!root.namespaceURI) {
    // Keep the serialized document valid as a standalone SVG even if the
    // source omitted xmlns (common in icon exports).
    markup = markup.replace(/<svg(?=[\s/>])/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return new Blob([markup], { type: 'image/svg+xml' });
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.decoding = 'async';
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Could not decode this SVG file'));
    image.src = url;
  });
  return image;
}

async function loadSized(
  info: SvgInfo,
  size: Size,
  viewport: Size | null,
): Promise<SvgSource | null> {
  const { width, height } = fitSize(size.width, size.height);
  const url = URL.createObjectURL(sizedSvgBlob(info, width, height, viewport));
  try {
    const image = await loadImage(url);
    return { image, url, width, height };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

async function loadSvg(input: ConvertInput): Promise<SvgSource> {
  const originalUrl = URL.createObjectURL(new Blob([input.data], { type: 'image/svg+xml' }));
  const info = parseSvg(input);

  if (info) {
    const known = markupSize(info);
    if (known) {
      const viewport = info.viewBox ? null : { width: info.width!, height: info.height! };
      const sized = await loadSized(info, known, viewport);
      if (sized) {
        URL.revokeObjectURL(originalUrl);
        return sized;
      }
    }
  }

  // Decode the original file to validate it and to obtain the browser's
  // natural dimensions when the markup alone does not define the size.
  let original: HTMLImageElement;
  try {
    original = await loadImage(originalUrl);
  } catch (err) {
    URL.revokeObjectURL(originalUrl);
    throw err;
  }

  const natural: Size = { width: original.naturalWidth, height: original.naturalHeight };
  const target = naturalSize(info, natural.width, natural.height);

  if (info) {
    const viewport = info.viewBox
      ? null
      : {
          width: info.width ?? (natural.width > 0 ? natural.width : FALLBACK_SIZE),
          height: info.height ?? (natural.height > 0 ? natural.height : FALLBACK_SIZE),
        };
    const sized = await loadSized(info, target, viewport);
    if (sized) {
      URL.revokeObjectURL(originalUrl);
      return sized;
    }
  }

  const { width, height } = fitSize(target.width, target.height);
  return { image: original, url: originalUrl, width, height };
}

function fitSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, MAX_SIDE / width, MAX_SIDE / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function registerSvgConverter(target: (typeof SVG_TARGETS)[number]): void {
  const { to, mime, quality, background } = target;
  registry.register(
    {
      id: `img-svg-${to}`,
      name: `SVG to ${to.toUpperCase()}`,
      description: `Rasterize SVG vector images to ${to.toUpperCase()} right in your browser`,
      category: 'image',
      from: 'svg',
      to,
      source: 'builtin',
      icon: svgIconForExt(to),
    },
    async (input: ConvertInput) => {
      const source = await loadSvg(input);
      try {
        const { width, height } = source;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D is not available in this browser');

        // JPEG has no alpha channel: transparent SVG areas would otherwise
        // turn black. PNG/WebP keep transparency.
        if (background) {
          ctx.fillStyle = background;
          ctx.fillRect(0, 0, width, height);
        }
        // The SVG was rewritten with this exact pixel size, so draw it 1:1
        // (no canvas-side scaling that could distort or blur the artwork).
        ctx.drawImage(source.image, 0, 0, width, height);

        let blob: Blob;
        try {
          blob = await canvasToBlob(canvas, mime, quality);
        } catch (err) {
          if (err instanceof DOMException && err.name === 'SecurityError') {
            throw new Error(
              'Could not export this SVG: it references external resources. Embed images and fonts in the SVG and try again.',
            );
          }
          throw new Error(`Could not encode SVG to ${to.toUpperCase()}: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }

        return toResult(blob, `${baseNoExt(input.name)}.${to}`);
      } finally {
        URL.revokeObjectURL(source.url);
      }
    },
  );
}

function baseNoExt(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

export function registerSvgConverters(): void {
  for (const target of SVG_TARGETS) {
    registerSvgConverter(target);
  }
}
