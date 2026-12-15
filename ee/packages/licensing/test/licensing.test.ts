import { describe, expect, it } from 'vitest';
import { featuresFromLicense } from '../src/index';

const claims = {
  license_id: 'lic_123',
  licensee: 'Example Co',
  edition: 'enterprise',
  features: ['scim_provisioning', 'audit_log_export', 'from_a_newer_release'],
  issued_at: '2026-01-01T00:00:00Z',
  expires_at: '2027-01-01T00:00:00Z',
};

describe('featuresFromLicense', () => {
  it('turns a current license into its edition and known features', () => {
    const status = featuresFromLicense(claims, new Date('2026-06-01T00:00:00Z'));
    expect(status.state).toBe('valid');
    expect(status.features.edition).toBe('enterprise');
    expect(status.features.licensee).toBe('Example Co');
    expect(status.features.enabled()).toEqual(['scim_provisioning', 'audit_log_export']);
    expect(status.features.isEnabled('sso_enforcement')).toBe(false);
  });

  it('falls back to Community when the license has expired or not started', () => {
    expect(featuresFromLicense(claims, new Date('2027-01-01T00:00:00Z'))).toMatchObject({
      state: 'expired',
      features: { edition: 'community' },
    });
    expect(featuresFromLicense(claims, new Date('2025-12-31T00:00:00Z')).state).toBe('not_yet_valid');
  });

  it('rejects malformed claims, including a "community" license', () => {
    expect(featuresFromLicense({ ...claims, edition: 'community' }).state).toBe('invalid');
    expect(featuresFromLicense({ ...claims, expires_at: 'soon' }).state).toBe('invalid');
    expect(featuresFromLicense(null).features.enabled()).toEqual([]);
  });
});
