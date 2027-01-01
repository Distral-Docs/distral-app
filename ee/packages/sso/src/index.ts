// Copyright (c) Distral. Commercial license — see ee/LICENSE.
import { createPublicKey, verify } from 'node:crypto';
import { Hono } from 'hono';
import { FeatureNotLicensedError, requireFeature, type FeatureSet, type UserRole } from '@distral/shared';
import { userForSignIn } from '@distral/server/auth/users';
import type { AuthStore } from '@distral/server/auth/store';

export interface SsoEnforcementConfig {
  blockPasswordLogin?: boolean;
  blockNonAdminPatCreation?: boolean;
  saml?: {
    entityId: string;
    acsUrl: string;
    idpCertificatePem: string;
    defaultRole?: UserRole;
  };
}

export function resolveSsoEnforcement(features: FeatureSet, config: SsoEnforcementConfig | undefined) {
  if (!features.isEnabled('sso_enforcement') || !config) return undefined;
  return {
    blockPasswordLogin: Boolean(config.blockPasswordLogin),
    blockNonAdminPatCreation: Boolean(config.blockNonAdminPatCreation),
  };
}

/**
 * Creates SAML 2.0 SP metadata XML and signed-assertion ACS endpoint.
 * Gated behind `sso_enforcement` (402 FEATURE_NOT_LICENSED under Community).
 */
export function createSamlRoutes(opts: {
  features: FeatureSet;
  authStore: AuthStore;
  config: NonNullable<SsoEnforcementConfig['saml']>;
  ownerEmails?: string[];
}): Hono {
  const { features, authStore, config } = opts;
  const app = new Hono();

  app.get('/metadata', (c) => {
    try {
      requireFeature(features, 'sso_enforcement');
    } catch (err) {
      if (err instanceof FeatureNotLicensedError) return c.json(err.toJSON(), 402);
      throw err;
    }
    const xml = `<?xml version="1.0"?>
<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${config.entityId}">
  <SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${config.acsUrl}" index="1"/>
  </SPSSODescriptor>
</EntityDescriptor>`;
    return c.body(xml, 200, { 'content-type': 'application/samlmetadata+xml; charset=utf-8' });
  });

  app.post('/acs', async (c) => {
    try {
      requireFeature(features, 'sso_enforcement');
    } catch (err) {
      if (err instanceof FeatureNotLicensedError) return c.json(err.toJSON(), 402);
      throw err;
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      assertion_xml?: string;
      signature_b64?: string;
    };
    const xml = body.assertion_xml ?? '';
    const sigB64 = body.signature_b64 ?? '';
    if (!xml || !sigB64) {
      return c.json({ code: 'VALIDATION_ERROR', message: 'assertion_xml and signature_b64 are required' }, 400);
    }
    const pubKey = createPublicKey(config.idpCertificatePem);
    const valid = verify('RSA-SHA256', Buffer.from(xml, 'utf8'), pubKey, Buffer.from(sigB64, 'base64'));
    if (!valid) {
      return c.json({ code: 'UNAUTHORIZED', message: 'Invalid SAML assertion signature' }, 401);
    }
    const nameId = xml.match(/<(?:saml2?:)?NameID[^>]*>([^<]+)<\/(?:saml2?:)?NameID>/i)?.[1]?.trim();
    if (!nameId) {
      return c.json({ code: 'VALIDATION_ERROR', message: 'SAML assertion missing NameID' }, 400);
    }
    const displayName = xml.match(/Name="displayName"[^>]*>[\s\S]*?<[^>]*AttributeValue[^>]*>([^<]+)</i)?.[1]?.trim();
    const user = userForSignIn(
      authStore,
      {
        subject: nameId,
        email: nameId.includes('@') ? nameId : undefined,
        emailVerified: true,
        displayName,
      },
      { defaultRole: config.defaultRole ?? 'editor', ownerEmails: opts.ownerEmails ?? [] },
    );
    return c.json({ authenticated: true, user });
  });

  return app;
}
