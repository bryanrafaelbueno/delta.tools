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
const FALLBACK_SIZE = 1024;

interface SvgSource {
  image: HTMLImageElement;
  url: string;
  width: number;
  height: number;
}

function parseLength(value: string | null): number | null {
  if (!value) return null;
  const m = value.trim().match(/^(\d*\.?\d+)\s*(px)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// width/height may be percentages or physical units, so the viewBox is the
// most reliable fallback for an intrinsic pixel size.
function intrinsicSize(input: ConvertInput): { width: number; height: number } | null {
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(input.data), 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') return null;

  const width = parseLength(svg.getAttribute('width'));
  const height = parseLength(svg.getAttribute('height'));
  const parts = svg
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  const viewBox = parts?.length === 4 && parts.every(Number.isFinite) ? parts : null;

  if (width && height) return { width, height };
  if (viewBox && viewBox[2] > 0 && viewBox[3] > 0) {
    if (width) return { width, height: (width * viewBox[3]) / viewBox[2] };
    if (height) return { width: (height * viewBox[2]) / viewBox[3], height };
    return { width: viewBox[2], height: viewBox[3] };
  }
  return null;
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

  const intrinsic = intrinsicSize(input);
  const width = intrinsic?.width ?? (image.naturalWidth || FALLBACK_SIZE);
  const height = intrinsic?.height ?? (image.naturalHeight || FALLBACK_SIZE);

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
