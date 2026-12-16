// Copyright Distral. Licensed under the Distral Commercial License (ee/LICENSE).
// Not covered by the Apache-2.0 license of the rest of the repository.

/**
 * Turns the claims of a license into the feature set a server runs with.
 *
 * This package doesn't verify license keys yet: checking a key's signature
 * and producing these claims is the Phase 3 work tracked in ATR-64. Callers
 * must pass only claims from a key that has been verified.
 */
import {
  COMMUNITY_FEATURES,
  createFeatureSet,
  EDITIONS,
  isPaidFeature,
  type FeatureSet,
  type PaidFeature,
} from '@distral/shared';
import { z } from 'zod';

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
