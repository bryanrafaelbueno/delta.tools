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

function resolveSize(input: ConvertInput, naturalWidth: number, naturalHeight: number): Size {
  const fallback = (): Size =>
    naturalWidth > 0 && naturalHeight > 0
      ? fitFallback(naturalWidth, naturalHeight)
      : { width: FALLBACK_SIZE, height: FALLBACK_SIZE };

  const doc = new DOMParser().parseFromString(new TextDecoder().decode(input.data), 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') return fallback();

  const width = parseAbsoluteLength(svg.getAttribute('width'));
  const height = parseAbsoluteLength(svg.getAttribute('height'));
  if (width && height) return { width, height };

  const viewBox = parseViewBox(svg.getAttribute('viewBox'));
  if (viewBox) {
    const ratio = viewBox.width / viewBox.height;
    if (width) return { width, height: width / ratio };
    if (height) return { width: height * ratio, height };
    return fitFallback(viewBox.width, viewBox.height);
  }

  // No viewBox to infer an aspect ratio from: keep an absolute side when the
  // file declared one and let the browser's natural dimensions fill the other.
  // With neither, the browser's natural size is the default SVG viewport.
  if (width || height) {
    return {
      width: width ?? (naturalWidth > 0 ? naturalWidth : FALLBACK_SIZE),
      height: height ?? (naturalHeight > 0 ? naturalHeight : FALLBACK_SIZE),
    };
  }
  return fallback();
}

async function loadSvg(input: ConvertInput): Promise<SvgSource> {
  const url = URL.createObjectURL(new Blob([input.data], { type: 'image/svg+xml' }));
  const image = new Image();
  image.decoding = 'async';

  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('Could not decode this SVG file'));
      image.src = url;
    });
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }

  const { width, height } = resolveSize(input, image.naturalWidth, image.naturalHeight);
  return { image, url, width, height };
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
        const { width, height } = fitSize(source.width, source.height);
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
        // Browsers re-rasterize SVG images at the destination size, so drawing
        // the image at the target dimensions stays sharp even when upscaling.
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
