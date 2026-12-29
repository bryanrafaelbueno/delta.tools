// Validation for plugin manifests submitted to the marketplace.
//
// NOTE: escaping at render time is the primary XSS defense (see
// web/src/ui/escape.ts). These limits additionally keep stored metadata
// well-formed and bounded, and restrict icon/iconColor to safe forms.

export const DEFAULT_ICON = 'https://api.iconify.design/mdi/puzzle.svg?color=%2300d4aa';

const ID_RE = /^[a-z0-9][a-z0-9.-]{2,63}$/;
const EXT_RE = /^[a-z0-9]{1,8}$/;
// http(s) URL without whitespace/quotes/angle brackets, or a base64 SVG data URI.
const ICON_RE = /^(?:https?:\/\/[^\s"'<>]+|data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2})$/;
const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function validatePlugin(input) {
  const { id, name, version, description, icon, iconColor, inputs, outputs, entry } = input ?? {};

  if (!id || typeof id !== 'string' || !ID_RE.test(id)) {
    return 'id must be a lowercase reverse-domain identifier, e.g. com.example.tool';
  }
  if (typeof name !== 'string' || name.trim().length < 2 || name.length > 60 || CONTROL_RE.test(name)) {
    return 'name is required (2-60 chars)';
  }
  if (typeof version !== 'string' || !version.trim() || version.length > 32 || CONTROL_RE.test(version)) {
    return 'version is required (1-32 chars)';
  }
  if (typeof description !== 'string' || !description.trim() || description.length > 1000 || CONTROL_RE.test(description)) {
    return 'description is required (1-1000 chars)';
  }
  if (icon !== undefined && icon !== null && icon !== '') {
    if (typeof icon !== 'string' || icon.length > 20_000 || !ICON_RE.test(icon)) {
      return 'icon must be an http(s) URL or a base64 SVG data URI';
    }
  }
  if (iconColor !== undefined && iconColor !== null && iconColor !== '') {
    if (typeof iconColor !== 'string' || !COLOR_RE.test(iconColor)) {
      return 'iconColor must be a hex color like #00d4aa';
    }
  }
  if (
    !Array.isArray(inputs) ||
    inputs.length === 0 ||
    inputs.length > 24 ||
    !inputs.every((i) => typeof i === 'string' && EXT_RE.test(i))
  ) {
    return 'inputs must be a non-empty array of file extensions';
  }
  if (
    !Array.isArray(outputs) ||
    outputs.length === 0 ||
    outputs.length > 24 ||
    !outputs.every((o) => typeof o === 'string' && EXT_RE.test(o))
  ) {
    return 'outputs must be a non-empty array of file extensions';
  }
  if (!entry || typeof entry !== 'string' || !entry.trim() || entry.length > 200_000) {
    return 'entry (plugin code) is required and must be under 200KB';
  }
  return null;
}
