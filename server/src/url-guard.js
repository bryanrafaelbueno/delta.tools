// URL safety checks for server-side fetches (proxy + icon proxy).
//
// Blocks non-http(s) schemes, embedded credentials, localhost-ish hostnames,
// private/loopback/link-local/reserved IPv4 and IPv6 ranges, and hostnames
// that resolve to any such address. The validated result includes the
// resolved addresses so callers can pin the connection (avoiding DNS
// rebinding between validation and the actual request).
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export class UrlGuardError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UrlGuardError';
    this.code = code;
  }
}

function parseIpv4(address) {
  if (typeof address !== 'string' || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) return null;
  const parts = address.split('.').map(Number);
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

function isPrivateIpv4(parts) {
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // documentation
  if (a === 203 && b === 0 && c === 113) return true; // documentation
  if (a >= 224) return true; // multicast + reserved/broadcast
  return false;
}

function expandIpv6(address) {
  let addr = String(address).toLowerCase().split('%')[0];
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);
  if (addr.includes('.')) {
    const idx = addr.lastIndexOf(':');
    if (idx < 0) return null;
    const v4 = parseIpv4(addr.slice(idx + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    addr = `${addr.slice(0, idx + 1)}${hi}:${lo}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 0) return null;
  const groups = [...head, ...Array(Math.max(0, missing)).fill('0'), ...tail];
  if (groups.length !== 8) return null;
  const out = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
}

function isPrivateIpv6(groups) {
  const [h0, h1, h2, h3, h4, h5, h6, h7] = groups;
  const embeddedV4 = () => isPrivateIpv4([h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff]);
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    // ::, ::1, IPv4-compatible ::/96 (deprecated) — all treated as unsafe.
    return true;
  }
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return embeddedV4(); // IPv4-mapped ::ffff:0:0/96
  }
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return embeddedV4(); // NAT64 64:ff9b::/96
  }
  if (h0 === 0x2002) return embeddedV4(); // 6to4 2002::/16
  if ((h0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((h0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((h0 & 0xffc0) === 0xfec0) return true; // site-local fec0::/10
  if ((h0 & 0xff00) === 0xff00) return true; // multicast ff00::/8
  if (h0 === 0x2001 && h1 === 0x0db8) return true; // documentation 2001:db8::/32
  if (h0 === 0x2001 && h1 === 0x0000) return true; // Teredo 2001::/32
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true; // discard 100::/64
  if ((h0 & 0xe000) !== 0x2000) return true; // not global unicast 2000::/3
  return false;
}

/** True for anything that is not a public, globally routable IP address. */
export function isPrivateIp(address) {
  let clean = String(address ?? '').trim();
  if (clean.startsWith('[') && clean.endsWith(']')) clean = clean.slice(1, -1);
  const family = isIP(clean);
  if (family === 4) {
    const parts = parseIpv4(clean);
    return !parts || isPrivateIpv4(parts);
  }
  if (family === 6) {
    const groups = expandIpv6(clean);
    return !groups || isPrivateIpv6(groups);
  }
  return true;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'instance-data',
]);

function isBlockedHostname(host) {
  return (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain')
  );
}

/**
 * Parse and validate a user-supplied URL for server-side fetching.
 *
 * @param {string} rawUrl
 * @param {{ lookup?: (host: string, opts: object) => Promise<Array<{address: string}> | string>, lookupAll?: boolean }} [options]
 * @returns {Promise<{ url: string, protocol: string, hostname: string, port: string, path: string, address: string, addresses: string[], isLiteralIp: boolean }>}
 */
export async function validatePublicUrl(rawUrl, { lookup } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    throw new UrlGuardError('EBADURL', 'url must be a valid absolute URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UrlGuardError('EBADURL', 'only http(s) URLs are allowed');
  }
  if (parsed.username || parsed.password) {
    throw new UrlGuardError('EHOSTBLOCKED', 'host not allowed');
  }
  let host = parsed.hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  host = host.replace(/\.$/, '');
  if (!host || isBlockedHostname(host)) {
    throw new UrlGuardError('EHOSTBLOCKED', 'host not allowed');
  }

  const literalFamily = isIP(host);
  let addresses;
  if (literalFamily) {
    if (isPrivateIp(host)) throw new UrlGuardError('EHOSTBLOCKED', 'host not allowed');
    addresses = [host];
  } else {
    const doLookup = lookup || dnsLookup;
    let records;
    try {
      records = await doLookup(host, { all: true, verbatim: true });
    } catch {
      throw new UrlGuardError('EDNS', 'could not resolve host');
    }
    if (!Array.isArray(records)) records = [records];
    addresses = records
      .map((r) => (typeof r === 'string' ? r : r?.address))
      .filter((a) => typeof a === 'string' && a.length > 0);
    if (!addresses.length) throw new UrlGuardError('EDNS', 'could not resolve host');
    // Fail closed if any resolved address is private — the HTTP client could
    // pick any of them.
    if (addresses.some((a) => isPrivateIp(a))) {
      throw new UrlGuardError('EHOSTBLOCKED', 'host not allowed');
    }
  }

  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  return {
    url: parsed.toString(),
    protocol: parsed.protocol,
    hostname: host,
    port,
    path: `${parsed.pathname}${parsed.search}`,
    address: addresses[0],
    addresses,
    isLiteralIp: Boolean(literalFamily),
  };
}
