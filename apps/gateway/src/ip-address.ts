/**
 * Pure, zero-dependency IPv4 and IPv6 classification for SSRF defense-in-depth.
 *
 * Kept local inside @distral/gateway so `apps/gateway/Dockerfile` builds and runs
 * completely standalone without pulling workspace packages into the front-door image;
 * `test/gateway-units.test.ts` asserts parity with `@distral/shared`.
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
  if (!clean || (clean.startsWith(':') && !clean.startsWith('::'))) return null;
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

export function extractEmbeddedIpv4FromBytes(bytes: Uint8Array): string | null {
  const isV4Mapped = bytesAllZero(bytes, 0, 10) && bytes[10] === 0xff && bytes[11] === 0xff;
  const isV4Translated =
    bytesAllZero(bytes, 0, 8) && bytes[8] === 0xff && bytes[9] === 0xff && bytes[10] === 0 && bytes[11] === 0;
  const isNat64WellKnown =
    bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytesAllZero(bytes, 4, 12);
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

export function isPrivateOrReservedIp(ip: string): boolean {
  const v4 = parseIpv4Octets(ip);
  if (v4) {
    const [a, b, c] = v4;
    return (
      a === 0 ||
      a === 10 ||
      (a === 100 && b >= 64 && b <= 127) ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    );
  }
  const bytes = expandIpv6Bytes(ip);
  if (!bytes) return true;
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
  if (bytesAllZero(bytes, 0, 15) && (bytes[15] === 0 || bytes[15] === 1)) return true;
  if (bytes[0] === 0x01 && bytes[1] === 0x00 && bytesAllZero(bytes, 2, 8)) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && (bytes[2]! & 0xfe) === 0x00) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return true;
  if ((bytes[0]! & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true;
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0xc0) return true;
  if (bytes[0] === 0xff) return true;
  return false;
}

export function isPublicRoutableIp(ip: string): boolean {
  if (parseIpv4Octets(ip)) return !isPrivateOrReservedIp(ip);
  if (expandIpv6Bytes(ip)) return !isPrivateOrReservedIp(ip);
  return false;
}
