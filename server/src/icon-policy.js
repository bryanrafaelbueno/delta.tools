// Allowlist for the icon proxy. Hosts and paths are pinned to the exact
// upstream endpoints the app actually uses. In particular cdn.jsdelivr.net is
// limited to the theSVG data file — it must never serve arbitrary repository
// files (jsDelivr serves attacker-controlled GitHub content, which would let
// an attacker host a script-bearing SVG on our origin).

const SVGL_FILE = /^\/svg\/[A-Za-z0-9][A-Za-z0-9._-]*\.svg$/;
const THESVG_FILE = /^\/icons\/[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*\.svg$/;
const ICONIFY_FILE = /^\/[a-z0-9-]+\/[a-z0-9-]+\.svg$/i;
const THESVG_JSON_PATH = '/gh/glincker/thesvg@main/src/data/icons.json';

/**
 * @param {string} raw
 * @returns {URL | null} parsed URL when allowed, otherwise null
 */
export function parseAllowedIconUrl(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (u.port) return null;
  const host = u.hostname.toLowerCase();
  const p = u.pathname;

  if (host === 'api.svgl.app') {
    if (p === '/' || p === '' || p === '/categories' || p === '/categories/' || SVGL_FILE.test(p)) return u;
    return null;
  }
  if (host === 'svgl.app') {
    if (SVGL_FILE.test(p) || /^\/library\/[A-Za-z0-9][A-Za-z0-9._-]*\.svg$/.test(p)) return u;
    return null;
  }
  if (host === 'thesvg.org') {
    return THESVG_FILE.test(p) ? u : null;
  }
  if (host === 'api.iconify.design') {
    return ICONIFY_FILE.test(p) ? u : null;
  }
  if (host === 'cdn.jsdelivr.net') {
    return p === THESVG_JSON_PATH ? u : null;
  }
  return null;
}

export function isAllowedIconUrl(raw) {
  return parseAllowedIconUrl(raw) !== null;
}

/** True when the response looks like a standalone SVG document. */
export function isSvgDocument(text) {
  if (typeof text !== 'string') return false;
  const cleaned = text.replace(/^\uFEFF/, '').trimStart();
  return /^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+svg[^>]*>\s*)?<svg[\s>]/i.test(
    cleaned,
  );
}

const UNSAFE_SVG_PATTERNS = [
  [/<script\b/i, 'script element'],
  [/<foreignObject\b/i, 'foreignObject element'],
  [/<iframe\b/i, 'iframe element'],
  [/<embed\b/i, 'embed element'],
  [/<object\b/i, 'object element'],
  [/<use\b[^>]*\bhref\s*=\s*["']?\s*(?:https?:|\/\/)/i, 'external use reference'],
  [/\son[a-z]+\s*=/i, 'event handler attribute'],
  [/\bjavascript\s*:/i, 'javascript URL'],
  [/\bdata\s*:\s*text\/html/i, 'data HTML URL'],
  [/\bexpression\s*\(/i, 'CSS expression'],
];

/** @returns {string | null} reason when the SVG contains active content */
export function findUnsafeSvgReason(text) {
  if (typeof text !== 'string') return 'not text';
  for (const [re, reason] of UNSAFE_SVG_PATTERNS) {
    if (re.test(text)) return reason;
  }
  return null;
}

export function isSafeSvg(text) {
  return isSvgDocument(text) && findUnsafeSvgReason(text) === null;
}
