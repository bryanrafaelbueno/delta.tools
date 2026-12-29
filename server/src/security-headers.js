// Security headers shared between the Express app and the static HTML shell.
//
// The main app shell uses a strict script policy: no 'unsafe-inline'. The
// 'unsafe-eval' source is still required by the Emscripten/ffmpeg.wasm core
// used for audio/video conversion. The plugin sandbox is a separate document
// (/sandbox.html) with its own CSP, so it does not weaken the app policy.
// Keep in sync with the <meta> CSP in web/index.html and the "/" + "/index.html"
// header rule in vercel.json (meta CSP cannot carry frame-ancestors).
const APP_CSP_BASE = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' blob: data:",
  "media-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
];

// Same policy minus frame-ancestors (ignored in <meta>; X-Frame-Options +
// the response header cover framing for the static shell).
export const APP_CSP_META = APP_CSP_BASE.join('; ');
export const APP_CSP = `${APP_CSP_META}; frame-ancestors 'none'`;

// The plugin sandbox document is intentionally frameable by the app (it is
// loaded in a sandboxed iframe) but its own meta CSP restricts scripts/network.
export const SANDBOX_PATH = '/sandbox.html';

export const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};
