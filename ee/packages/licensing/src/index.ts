// Copyright Distral. Licensed under the Distral Commercial License (ee/LICENSE).
// Not covered by the Apache-2.0 license of the rest of the repository.

/**
 * Verifies offline Ed25519-signed commercial license keys (`dst_lic_v1.<claims>.<sig>`)
 * and turns verified claims into the FeatureSet a server runs with.
 */
import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import {
  COMMUNITY_FEATURES,
  createFeatureSet,
  EDITIONS,
  isPaidFeature,
  type FeatureSet,
  type PaidFeature,
} from '@distral/shared';
import { z } from 'zod';

export const LICENSE_KEY_PREFIX = 'dst_lic_v1';

export const licenseClaimsSchema = z.object({
  /** Stable id of the license, for support and audit. */
  license_id: z.string().min(1),
  licensee: z.string().min(1),
  edition: z.enum(EDITIONS).exclude(['community']),
  /** Paid feature keys. Unknown keys are ignored, so an older server accepts a newer license. */
  features: z.array(z.string()),
  issued_at: z.iso.datetime(),
  expires_at: z.iso.datetime(),
});
export type LicenseClaims = z.infer<typeof licenseClaimsSchema>;

export type LicenseStatus =
  | { state: 'valid'; features: FeatureSet; claims: LicenseClaims }
  | { state: 'expired' | 'not_yet_valid' | 'invalid'; features: FeatureSet; reason: string };

/**
 * Checks verified claims against the clock. Anything other than a valid,
 * current license falls back to Community features, so a lapsed license
 * never stops the wiki itself from working.
 */
export function featuresFromLicense(claims: unknown, now: Date = new Date()): LicenseStatus {
  const parsed = licenseClaimsSchema.safeParse(claims);
  if (!parsed.success) {
    return { state: 'invalid', features: COMMUNITY_FEATURES, reason: 'The license claims are malformed.' };
  }
  const c = parsed.data;
  if (now.getTime() < Date.parse(c.issued_at)) {
    return { state: 'not_yet_valid', features: COMMUNITY_FEATURES, reason: `The license starts at ${c.issued_at}.` };
  }
  if (now.getTime() >= Date.parse(c.expires_at)) {
    return { state: 'expired', features: COMMUNITY_FEATURES, reason: `The license expired at ${c.expires_at}.` };
  }
  const features = c.features.filter(isPaidFeature) as PaidFeature[];
  return {
    state: 'valid',
    claims: c,
    features: createFeatureSet({
      edition: c.edition,
      features,
      licensee: c.licensee,
      expiresAt: c.expires_at,
    }),
  };
}

/**
 * Signs validated license claims with an Ed25519 private key (PKCS#8 PEM) into
 * a compact `dst_lic_v1.<claimsB64Url>.<sigB64Url>` offline license key.
 */
export function signLicenseKey(claims: LicenseClaims, privateKeyPem: string): string {
  const validated = licenseClaimsSchema.parse(claims);
  const privateKey = createPrivateKey(privateKeyPem);
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('License signing key must be an Ed25519 private key');
  }
  const payloadB64 = Buffer.from(JSON.stringify(validated), 'utf8').toString('base64url');
  const signingInput = `${LICENSE_KEY_PREFIX}.${payloadB64}`;
  const sigB64 = cryptoSign(null, Buffer.from(signingInput, 'utf8'), privateKey).toString('base64url');
  return `${signingInput}.${sigB64}`;
}

/**
 * Cryptographically verifies an Ed25519-signed license key (`dst_lic_v1.<claims>.<sig>`)
 * against `publicKeyPem` (SPKI PEM) and evaluates its validity window. Any signature,
 * key-type, encoding, or expiry failure degrades gracefully to `COMMUNITY_FEATURES`.
 */
export function verifyLicenseKey(
  licenseKey: string | null | undefined,
  publicKeyPem: string,
  now: Date = new Date(),
): LicenseStatus {
  if (!licenseKey || typeof licenseKey !== 'string') {
    return { state: 'invalid', features: COMMUNITY_FEATURES, reason: 'No license key was provided.' };
  }
  const parts = licenseKey.trim().split('.');
  if (parts.length !== 3 || parts[0] !== LICENSE_KEY_PREFIX || !parts[1] || !parts[2]) {
    return { state: 'invalid', features: COMMUNITY_FEATURES, reason: 'The license key format is invalid.' };
  }
  if (!/^[A-Za-z0-9_-]+$/.test(parts[1]) || !/^[A-Za-z0-9_-]+$/.test(parts[2])) {
    return { state: 'invalid', features: COMMUNITY_FEATURES, reason: 'The license key encoding is invalid.' };
  }

  let publicKey;
  try {
    publicKey = createPublicKey(publicKeyPem);
  } catch {
    return { state: 'invalid', features: COMMUNITY_FEATURES, reason: 'The license verification public key is invalid.' };
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') {
    return { state: 'invalid', features: COMMUNITY_FEATURES, reason: 'The license verification key must be Ed25519.' };
  }

  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
  const signature = Buffer.from(parts[2], 'base64url');
  if (signature.length !== 64) {
    return { state: 'invalid', features: COMMUNITY_FEATURES, reason: 'The license signature length is invalid.' };
  }

  let verified = false;
  try {
    verified = cryptoVerify(null, signingInput, publicKey, signature);
  } catch {
    verified = false;
  }
  if (!verified) {
    return { state: 'invalid', features: COMMUNITY_FEATURES, reason: 'The license signature verification failed.' };
  }

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return { state: 'invalid', features: COMMUNITY_FEATURES, reason: 'The license payload is not valid JSON.' };
  }
  return featuresFromLicense(claims, now);
}
