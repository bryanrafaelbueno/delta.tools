import { download, formatBytes } from '../converters/helpers';

export interface PreviewableResult {
  name: string;
  type: string;
  data: ArrayBuffer;
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  heic: 'image/heic',
  heif: 'image/heif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  jxl: 'image/jxl',
};

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** MIME type for previewable image output, or null when it is not an image. */
export function imageMime(result: { name: string; type?: string }): string | null {
  const type = (result.type ?? '').toLowerCase();
  if (type.startsWith('image/')) return type;
  return MIME_BY_EXT[extensionOf(result.name)] ?? null;
}

export function isImageOutput(result: { name: string; type?: string }): boolean {
  return imageMime(result) !== null;
}

export interface ImagePreviewHandle {
  url: string;
  img: HTMLImageElement;
  revoke: () => void;
}

/**
 * Creates an object URL + <img> for an image conversion result. The caller owns
 * the URL and must call revoke() when the preview is removed or the view
 * unmounts. Load errors revoke automatically.
 */
export function createImagePreview(
  result: PreviewableResult,
  className = '',
): ImagePreviewHandle | null {
  const mime = imageMime(result);
  if (!mime) return null;

  const url = URL.createObjectURL(new Blob([result.data], { type: mime }));
  const img = document.createElement('img');
  if (className) img.className = className;
  img.alt = result.name;
  img.decoding = 'async';
  img.loading = 'lazy';

  let revoked = false;
  const revoke = (): void => {
    if (revoked) return;
    revoked = true;
    URL.revokeObjectURL(url);
  };
  img.addEventListener('error', revoke, { once: true });
  img.src = url;

  return { url, img, revoke };
}

let closeActivePreview: (() => void) | null = null;

/**
 * Opens a lightbox preview for an image result. Reuses the caller's object URL,
 * so the caller stays responsible for revoking it.
 */
export function openImagePreview(result: PreviewableResult, url: string): void {
  closeActivePreview?.();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay image-preview-overlay';
  overlay.innerHTML = `
    <div class="modal image-preview-modal" role="dialog" aria-modal="true" aria-label="Image preview">
      <div class="image-preview-head">
        <div class="file-name image-preview-name"></div>
        <div class="file-size image-preview-meta"></div>
      </div>
      <div class="image-preview-stage"><img alt=""></div>
      <div class="modal-actions">
        <button class="btn btn-primary" type="button" data-action="download-preview">Download</button>
        <button class="btn btn-ghost" type="button" data-action="close-preview">Close</button>
      </div>
    </div>
  `;

  const img = overlay.querySelector('.image-preview-stage img') as HTMLImageElement;
  const stage = overlay.querySelector('.image-preview-stage') as HTMLElement;
  const nameEl = overlay.querySelector('.image-preview-name') as HTMLElement;
  const metaEl = overlay.querySelector('.image-preview-meta') as HTMLElement;

  nameEl.textContent = result.name;
  metaEl.textContent = formatBytes(result.data.byteLength);
  img.alt = result.name;

  const updateMeta = (): void => {
    if (!img.naturalWidth) return;
    metaEl.textContent = `${formatBytes(result.data.byteLength)} · ${img.naturalWidth} × ${img.naturalHeight} px`;
  };
  img.addEventListener('load', updateMeta);
  img.addEventListener('error', () => {
    stage.innerHTML = '<div class="image-preview-error">Preview not available for this format.</div>';
  });
  img.src = url;
  if (img.complete) updateMeta();

  const close = (): void => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
    if (closeActivePreview === close) closeActivePreview = null;
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') close();
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  overlay.querySelector('[data-action="close-preview"]')!.addEventListener('click', close);
  overlay.querySelector('[data-action="download-preview"]')!.addEventListener('click', () => {
    download(result.data, result.name);
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  closeActivePreview = close;
  (overlay.querySelector('[data-action="close-preview"]') as HTMLButtonElement).focus();
}

function dismissPreview(): void {
  closeActivePreview?.();
}

// A route change swaps #app but overlays live on <body>; drop the lightbox so
// it cannot linger over the next page (or point at a revoked object URL).
window.addEventListener('delta:navigate', dismissPreview);
window.addEventListener('popstate', dismissPreview);
