/**
 * Pure, runtime-agnostic IPv4 and IPv6 classification for SSRF defense-in-depth.
 *
 * Shared across @distral/core (extensions), @distral/server (CIMD & webhooks),
 * and @distral/gateway (self-hosted Distral Connect egress) so every outbound
 * connection check evaluates non-compressed IPv6, IPv4-mapped (::ffff:0:0/96),
 * SIIT IPv4-translated (::ffff:0:0:0/96), IPv4-compatible, RFC 6052 NAT64
 * (64:ff9b::/96), RFC 8215 local-use NAT64 (64:ff9b:1::/48), and cloud metadata
 * addresses identically at the byte level.
 */

export function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    out.push(value);
  }
  return out as [number, number, number, number];
}

export function expandIpv6Bytes(ip: string): Uint8Array | null {
  if (!ip.includes(':')) return null;
  const clean = ip.trim().replace(/^\[|\]$/g, '').toLowerCase().split('%')[0]!;
  if (!clean || clean.startsWith(':') && !clean.startsWith('::')) return null;
  if (clean.endsWith(':') && !clean.endsWith('::')) return null;

  const halves = clean.split('::');
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const parts = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      if (!part) return null;
      if (part.includes('.')) {
        if (i !== parts.length - 1) return null;
        const octs = parseIpv4Octets(part);
        if (!octs) return null;
        out.push(((octs[0] << 8) | octs[1]) & 0xffff, ((octs[2] << 8) | octs[3]) & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(Number.parseInt(part, 16));
      }
    }
    return out;
  };

  const left = parseSide(halves[0]!);
  if (!left) return null;

  let groups: number[];
  if (halves.length === 2) {
    const right = parseSide(halves[1]!);
    if (!right || left.length + right.length >= 8) return null;
    groups = [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    bytes[i * 2] = (groups[i]! >>> 8) & 0xff;
    bytes[i * 2 + 1] = groups[i]! & 0xff;
  }
  return bytes;
}

function bytesAllZero(bytes: Uint8Array, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

/** Extracts an embedded IPv4 address from mapped, translated, compatible, or NAT64 IPv6 bytes. */
export function extractEmbeddedIpv4FromBytes(bytes: Uint8Array): string | null {
  const isV4Mapped = bytesAllZero(bytes, 0, 10) && bytes[10] === 0xff && bytes[11] === 0xff;
  const isV4Translated =
    bytesAllZero(bytes, 0, 8) && bytes[8] === 0xff && bytes[9] === 0xff && bytes[10] === 0 && bytes[11] === 0;
  const isNat64WellKnown =
    bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytesAllZero(bytes, 4, 12);
  // RFC 8215 local-use NAT64 prefix 64:ff9b:1::/48 embeds IPv4 in the low 32 bits (or bits 64..95).
  const isNat64Local =
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes[4] === 0x00 &&
    bytes[5] === 0x01;
  const isV4Compatible =
    bytesAllZero(bytes, 0, 12) && !(bytesAllZero(bytes, 12, 15) && (bytes[15] === 0 || bytes[15] === 1));

  if (isV4Mapped || isV4Translated || isNat64WellKnown || isNat64Local || isV4Compatible) {
    return `${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`;
  }
  return null;
}

export function isAwsIpv6ImdsBytes(bytes: Uint8Array): boolean {
  return (
    bytes[0] === 0xfd &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x0e &&
    bytes[3] === 0xc2 &&
    bytesAllZero(bytes, 4, 14) &&
    bytes[14] === 0x02 &&
    bytes[15] === 0x54
  );
}

/** True for cloud metadata, unspecified (`0.0.0.0/8`, `::`), and link-local ranges (`169.254.0.0/16`, `fe80::/10`). */
export function isLinkLocalOrMetadataIp(ip: string): boolean {
  const v4 = parseIpv4Octets(ip);
  if (v4) {
    const [a, b] = v4;
    return a === 0 || (a === 169 && b === 254);
  }
  const bytes = expandIpv6Bytes(ip);
  if (!bytes) return true;
  const embedded = extractEmbeddedIpv4FromBytes(bytes);
  if (embedded) return isLinkLocalOrMetadataIp(embedded);
  if (bytesAllZero(bytes, 0, 16)) return true; // ::
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true; // fe80::/10
  return isAwsIpv6ImdsBytes(bytes);
}

/** True for loopback, private, link-local, CGNAT, NAT64-local, multicast, documentation, and reserved IPs. */
export function isPrivateOrReservedIp(ip: string): boolean {
  const v4 = parseIpv4Octets(ip);
  if (v4) {
    const [a, b, c] = v4;
    return (
      a === 0 || // 0.0.0.0/8
      a === 10 || // 10.0.0.0/8
      (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
      a === 127 || // 127.0.0.0/8 loopback
      (a === 169 && b === 254) || // 169.254.0.0/16 link-local / metadata
      (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 private
      (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0.0/24, 192.0.2.0/24
      (a === 192 && b === 88 && c === 99) || // 192.88.99.0/24 6to4 relay
      (a === 192 && b === 168) || // 192.168.0.0/16 private
      (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmarking
      (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 documentation
      (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 documentation
      a >= 224 // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
    );
  }
  const bytes = expandIpv6Bytes(ip);
  if (!bytes) return true;
  // RFC 8215 local-use NAT64 (64:ff9b:1::/48) is always private/translation-local.
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes[4] === 0x00 &&
    bytes[5] === 0x01
  ) {
    return true;
  }
  const embedded = extractEmbeddedIpv4FromBytes(bytes);
  if (embedded) return isPrivateOrReservedIp(embedded);
  if (bytesAllZero(bytes, 0, 15) && (bytes[15] === 0 || bytes[15] === 1)) return true; // :: and ::1
  if (bytes[0] === 0x01 && bytes[1] === 0x00 && bytesAllZero(bytes, 2, 8)) return true; // 100::/64 discard
  if (bytes[0] === 0x20 && (bytes[1] === 0x01 && (bytes[2]! & 0xfe) === 0x00)) return true; // 2001::/23 IETF/Teredo
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true; // 2001:db8::/32 doc
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return true; // 2002::/16 6to4
  if ((bytes[0]! & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0xc0) return true; // fec0::/10 site-local
  if (bytes[0] === 0xff) return true; // ff00::/8 multicast
  return false;
}

/** True only when `ip` is a valid, globally routable public IPv4 or IPv6 address. */
export function isPublicRoutableIp(ip: string): boolean {
  if (parseIpv4Octets(ip)) return !isPrivateOrReservedIp(ip);
  if (expandIpv6Bytes(ip)) return !isPrivateOrReservedIp(ip);
  return false;
}
