// Copyright Distral. Licensed under the Distral Commercial License (ee/LICENSE).
// Not covered by the Apache-2.0 license of the rest of the repository.

import { createAuditExportRoutes } from '@distral/ee-audit';
import { verifyLicenseKey, type LicenseStatus } from '@distral/ee-licensing';
import { createScimRoutes, type ScimOptions } from '@distral/ee-scim';
import type { DistralAppOptions } from '@distral/server/app';
import { DISTRAL_VERSION } from '@distral/server/version';

export interface EnterpriseOptions {
  /** The key the customer was given. Without a valid one the server runs as Community. */
  licenseKey: string | undefined;
  /** The public half of the key that licenses are signed with (Ed25519, PEM). */
  licensePublicKey: string;
  /** Turns SCIM on, where the license allows it. */
  scim?: Pick<ScimOptions, 'bearerToken' | 'defaultRole'>;
}

/**
 * What an Enterprise build passes to `createDistralApp` or `main`: the features its license allows,
 * and the routes of the paid features that live in ee/.
 */
export function enterpriseOptions(options: EnterpriseOptions): { license: LicenseStatus; app: DistralAppOptions } {
  const license = verifyLicenseKey(options.licenseKey, options.licensePublicKey);
  return {
    license,
    app: {
      // Left out when there is no valid license, so the server works out its own edition as usual.
      ...(license.state === 'valid' ? { features: license.features } : {}),
      extend: ({ app, api, principalOf, auditStore, authStore, config, features }) => {
        api.route('/', createAuditExportRoutes({ features, auditStore, principalOf, version: DISTRAL_VERSION }));
        if (options.scim) {
          app.route('/scim/v2', createScimRoutes({ ...options.scim, features, authStore, baseUrl: `${config.baseUrl}/scim/v2` }));
        }
      },
    },
  };
}
