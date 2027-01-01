// Copyright (c) Distral. Commercial license — see ee/LICENSE.
import { COMMUNITY_FEATURES, type FeatureSet, type UserRole } from '@distral/shared';
import { createDistralApp, type DistralAppInstance, type DistralAppOptions } from '@distral/server/app';
import type { ServerConfig } from '@distral/server/config';
import { verifyLicenseKey, type LicenseStatus } from '@distral/ee-licensing';
import { EnterprisePermissionsService, registerPermissionRoutes } from '@distral/ee-permissions';
import { createScimRoutes } from '@distral/ee-scim';
import { createSamlRoutes, resolveSsoEnforcement, type SsoEnforcementConfig } from '@distral/ee-sso';
import { EnterpriseAuditExporter, registerAuditExportRoutes } from '@distral/ee-audit';
import { EnterpriseExternalSyncService } from '@distral/ee-sync';

export interface EnterpriseAppOptions extends Omit<DistralAppOptions, 'features' | 'pageAccessHook' | 'ssoEnforcement' | 'extraPublicRoutes' | 'extraAuthedRoutes'> {
  licenseKey?: string;
  licensePublicKeyPem?: string;
  scim?: {
    bearerTokenHash?: string;
    bearerToken?: string;
    defaultRole?: UserRole;
    groupRoleMap?: Record<string, UserRole>;
  };
  sso?: SsoEnforcementConfig;
}

export interface EnterpriseAppInstance extends DistralAppInstance {
  licenseStatus: LicenseStatus;
  enterprisePermissions?: EnterprisePermissionsService;
  auditExporter?: EnterpriseAuditExporter;
  externalSync?: EnterpriseExternalSyncService;
}

/**
 * Wraps Apache-2.0 `createDistralApp` with offline-verified Ed25519 licensing
 * and mounts all commercial `ee/packages/*` features exclusively via Apache-2.0 hooks.
 * Falls back gracefully to `COMMUNITY_FEATURES` when no valid license is provided.
 */
export async function createEnterpriseDistralApp(
  config: ServerConfig,
  eeOptions: EnterpriseAppOptions = {},
): Promise<EnterpriseAppInstance> {
  const licenseStatus: LicenseStatus =
    eeOptions.licenseKey && eeOptions.licensePublicKeyPem
      ? verifyLicenseKey(eeOptions.licenseKey, eeOptions.licensePublicKeyPem)
      : { state: 'invalid', features: COMMUNITY_FEATURES, reason: 'No license key configured.' };
  const features: FeatureSet = licenseStatus.features;

  let enterprisePermissions: EnterprisePermissionsService | undefined;
  let auditExporter: EnterpriseAuditExporter | undefined;
  let externalSync: EnterpriseExternalSyncService | undefined;

  const ssoEnforcement = resolveSsoEnforcement(features, eeOptions.sso);

  const instance = await createDistralApp(config, {
    ...eeOptions,
    features,
    ssoEnforcement,
    extraPublicRoutes: (ctx) => {
      if (eeOptions.scim) {
        ctx.app.route(
          '/scim/v2',
          createScimRoutes({
            features: ctx.features,
            authStore: ctx.authStore,
            ...eeOptions.scim,
          }),
        );
      }
      if (eeOptions.sso?.saml) {
        ctx.app.route(
          '/sso/saml',
          createSamlRoutes({
            features: ctx.features,
            authStore: ctx.authStore,
            config: eeOptions.sso.saml,
            ownerEmails: ctx.config.ownerEmails,
          }),
        );
      }
    },
    extraAuthedRoutes: (ctx) => {
      enterprisePermissions = new EnterprisePermissionsService(ctx.stateDb, ctx.features);
      enterprisePermissions.init();
      ctx.knowledge.policy.setPageAccessHook(enterprisePermissions);
      registerPermissionRoutes(ctx.api, enterprisePermissions, ctx.getPrincipal);

      auditExporter = new EnterpriseAuditExporter(ctx.stateDb, ctx.auditStore, ctx.features);
      auditExporter.init();
      registerAuditExportRoutes(ctx.api, auditExporter, ctx.getPrincipal);

      externalSync = new EnterpriseExternalSyncService(ctx.stateDb, ctx.features, ctx.knowledge, ctx.proposals);
      externalSync.init();
    },
  });

  return {
    ...instance,
    licenseStatus,
    enterprisePermissions,
    auditExporter,
    externalSync,
  };
}
