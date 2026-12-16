import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Wraps and unwraps the per-secret data keys. The local implementation uses a key from the
 * environment; a KMS-backed one (the key never leaves the KMS) can replace it without changing
 * anything that stores secrets.
 */
export interface KeyWrapper {
  wrap(dataKey: Buffer): Buffer;
  unwrap(wrapped: Buffer): Buffer;
}

function seal(key: Buffer, plaintext: Buffer, aad: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function open(key: Buffer, sealed: Buffer, aad: Buffer): Buffer {
  if (sealed.length < 28) throw new Error('ciphertext too short');
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
  decipher.setAAD(aad);
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
}

export class LocalKeyWrapper implements KeyWrapper {
  constructor(private readonly masterKey: Buffer) {
    if (masterKey.length !== 32) throw new Error('master key must be 32 bytes');
  }
  wrap(dataKey: Buffer): Buffer {
    return seal(this.masterKey, dataKey, Buffer.from('distral-gateway:data-key'));
  }
  unwrap(wrapped: Buffer): Buffer {
    return open(this.masterKey, wrapped, Buffer.from('distral-gateway:data-key'));
  }
}

/**
 * Envelope encryption for secrets at rest. Each secret gets its own random data key, and
 * `context` (such as `link:<id>`) is bound into the ciphertext so a value copied to another
 * row fails to decrypt.
 */
export class SecretBox {
  constructor(private readonly wrapper: KeyWrapper) {}

  encrypt(plaintext: string, context: string): string {
    const dataKey = randomBytes(32);
    const wrapped = this.wrapper.wrap(dataKey);
    const sealed = seal(dataKey, Buffer.from(plaintext, 'utf8'), Buffer.from(context));
    return `v1.${wrapped.toString('base64url')}.${sealed.toString('base64url')}`;
  }

  decrypt(value: string, context: string): string {
    const [version, wrapped, sealed] = value.split('.');
    if (version !== 'v1' || !wrapped || !sealed) throw new Error('unknown secret format');
    const dataKey = this.wrapper.unwrap(Buffer.from(wrapped, 'base64url'));
    return open(dataKey, Buffer.from(sealed, 'base64url'), Buffer.from(context)).toString('utf8');
  }
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}
