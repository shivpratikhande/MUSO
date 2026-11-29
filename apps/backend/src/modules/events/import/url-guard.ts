import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * SSRF guard for user-supplied links. Only public http(s) URLs pass. Hosts that are, or resolve
 * to, loopback, private, link-local, carrier-grade NAT, multicast or other reserved addresses
 * are rejected before anything fetches them, whether that is Firecrawl or our own poster download.
 */

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, cloud metadata (169.254.169.254)
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['64:ff9b::', 96], // NAT64 (can embed private IPv4)
  ['64:ff9b:1::', 48],
  ['100::', 64], // discard
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (embeds IPv4)
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan'];

/** True for addresses that must never be fetched on a user's behalf. */
export function isBlockedIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return blocked.check(ip, 'ipv4');
  if (family === 6) {
    const lower = ip.toLowerCase();
    // IPv4-mapped (::ffff:a.b.c.d / ::ffff:7f00:1) and IPv4-compatible (::a.b.c.d) forms.
    const mapped = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return blocked.check(mapped[1]!, 'ipv4');
    const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1]!, 16);
      const lo = parseInt(hexMapped[2]!, 16);
      return blocked.check(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, 'ipv4');
    }
    return blocked.check(lower, 'ipv6');
  }
  return true; // not an IP at all: refuse rather than guess
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

export type HostLookup = (host: string) => Promise<string[]>;

const defaultLookup: HostLookup = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * Syntactic checks only (no DNS): scheme, credentials, port, and host name / IP literal.
 * Returns the parsed URL. The WHATWG parser normalises tricks like `http://2130706433/` and
 * `http://0x7f.1/` to `127.0.0.1`, so the IP check sees the real address.
 */
export function assertPublicHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('Enter a valid http(s) link');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new UnsafeUrlError('Only http(s) links can be imported');
  if (url.username || url.password)
    throw new UnsafeUrlError('Links with a username or password are not allowed');
  if (url.port && url.port !== '80' && url.port !== '443')
    throw new UnsafeUrlError('Links on non-standard ports are not allowed');

  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const bare = host.startsWith('[') ? host.slice(1, -1) : host;
  if (!bare) throw new UnsafeUrlError('Enter a valid http(s) link');
  if (isIP(bare)) {
    if (isBlockedIp(bare)) throw new UnsafeUrlError('That address is not publicly reachable');
    return url;
  }
  if (
    bare === 'localhost' ||
    !bare.includes('.') ||
    BLOCKED_HOST_SUFFIXES.some((s) => bare.endsWith(s))
  ) {
    throw new UnsafeUrlError('That address is not publicly reachable');
  }
  return url;
}

/**
 * Full check: syntax plus DNS. Every address the host resolves to must be public, so names like
 * `127.0.0.1.nip.io` are refused too. A host that does not resolve is refused.
 */
export async function assertPublicUrl(
  raw: string,
  lookup: HostLookup = defaultLookup,
): Promise<URL> {
  const url = assertPublicHttpUrl(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return url;
  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    throw new UnsafeUrlError('That website could not be found');
  }
  if (!addresses.length) throw new UnsafeUrlError('That website could not be found');
  if (addresses.some(isBlockedIp))
    throw new UnsafeUrlError('That address is not publicly reachable');
  return url;
}
