import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { featuresFromLicense, signLicenseKey, verifyLicenseKey, type LicenseClaims } from '../src/index';

const claims: LicenseClaims = {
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

describe('signLicenseKey and verifyLicenseKey (Ed25519)', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const otherPair = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const rsaPair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  it('verifies a valid Ed25519-signed license key and rejects tampering or wrong keys', () => {
    const key = signLicenseKey(claims, privateKey);
    const ok = verifyLicenseKey(key, publicKey, new Date('2026-06-01T00:00:00Z'));
    expect(ok.state).toBe('valid');
    expect(ok.features.edition).toBe('enterprise');
    expect(ok.features.enabled()).toEqual(['scim_provisioning', 'audit_log_export']);

    // Tampered payload falls back to Community features.
    const [, payloadB64, sigB64] = key.split('.');
    const tamperedPayload = Buffer.from(JSON.stringify({ ...claims, licensee: 'Evil Corp' })).toString('base64url');
    expect(verifyLicenseKey(`dst_lic_v1.${tamperedPayload}.${sigB64}`, publicKey).state).toBe('invalid');

    // Wrong Ed25519 public key or non-Ed25519 key type fails cleanly to Community.
    expect(verifyLicenseKey(key, otherPair.publicKey).state).toBe('invalid');
    expect(verifyLicenseKey(key, rsaPair.publicKey).state).toBe('invalid');
    expect(() => signLicenseKey(claims, rsaPair.privateKey)).toThrow(/Ed25519/);
    expect(verifyLicenseKey(`dst_lic_v1.${payloadB64}.bad`, publicKey).features.edition).toBe('community');
  });
});
