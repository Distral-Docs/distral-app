/**
 * Editions and paid features.
 *
 * Community builds compile against this interface and run with
 * `COMMUNITY_FEATURES`, which turns every paid feature off. Code for paid
 * features lives under `ee/` (commercial license) and is switched on only by a
 * feature set built from a valid license. This file is Apache-2.0, like the
 * rest of the core: it names the features, it doesn't implement them.
 */
import { DistralError } from './errors.js';

export const EDITIONS = ['community', 'enterprise', 'cloud'] as const;
export type Edition = (typeof EDITIONS)[number];

/** Every paid feature, with the name shown to people. Keys are stable: licenses refer to them. */
export const PAID_FEATURES = {
  member_roles: 'Choosing roles and spaces for members',
  scim_provisioning: 'SCIM user provisioning',
  sso_enforcement: 'Require single sign-on for every user',
  audit_log_export: 'Audit log export and retention policies',
  advanced_permissions: 'Page-level permissions and custom roles',
  external_sync: 'Scheduled sync from external sources',
  priority_support: 'Priority support',
} as const;
export type PaidFeature = keyof typeof PAID_FEATURES;

export function isPaidFeature(value: string): value is PaidFeature {
  return Object.prototype.hasOwnProperty.call(PAID_FEATURES, value);
}

export interface FeatureSet {
  readonly edition: Edition;
  /** Who the license was issued to. Not set for Community. */
  readonly licensee?: string;
  /** ISO time the license stops working. Not set for Community. */
  readonly expiresAt?: string;
  isEnabled(feature: PaidFeature): boolean;
  /** The enabled paid features, in `PAID_FEATURES` order. */
  enabled(): PaidFeature[];
}

export function createFeatureSet(options: {
  edition: Edition;
  features: Iterable<PaidFeature>;
  licensee?: string;
  expiresAt?: string;
}): FeatureSet {
  const on = new Set(options.features);
  const order = Object.keys(PAID_FEATURES) as PaidFeature[];
  return Object.freeze({
    edition: options.edition,
    ...(options.licensee ? { licensee: options.licensee } : {}),
    ...(options.expiresAt ? { expiresAt: options.expiresAt } : {}),
    isEnabled: (feature: PaidFeature) => on.has(feature),
    enabled: () => order.filter((f) => on.has(f)),
  });
}

/** What every build runs with until a license says otherwise: no paid features. */
export const COMMUNITY_FEATURES: FeatureSet = createFeatureSet({ edition: 'community', features: [] });

export class FeatureNotLicensedError extends DistralError {
  /** `what` names the exact thing somebody tried, where the feature's own name says too little. */
  constructor(feature: PaidFeature, what: string = PAID_FEATURES[feature]) {
    super(
      'FEATURE_NOT_LICENSED',
      `${what} needs a Distral Enterprise or Cloud license.`,
      402,
      { feature },
    );
  }
}

/** Guard for code paths that serve a paid feature. */
export function requireFeature(features: FeatureSet, feature: PaidFeature, what?: string): void {
  if (!features.isEnabled(feature)) throw new FeatureNotLicensedError(feature, what);
}

/** The JSON shape `/api/features` returns. */
export function describeFeatures(features: FeatureSet): {
  edition: Edition;
  licensee: string | null;
  expires_at: string | null;
  features: Array<{ key: PaidFeature; name: string; enabled: boolean }>;
} {
  return {
    edition: features.edition,
    licensee: features.licensee ?? null,
    expires_at: features.expiresAt ?? null,
    features: (Object.keys(PAID_FEATURES) as PaidFeature[]).map((key) => ({
      key,
      name: PAID_FEATURES[key],
      enabled: features.isEnabled(key),
    })),
  };
}
