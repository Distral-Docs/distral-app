import { COMMUNITY_FEATURES, createFeatureSet, requireFeature, type FeatureSet } from '@distral/shared';
import type { ServerConfig } from './config.js';

/** Distral Cloud's sign-in. Only Cloud can sign people in from here, so a server that uses it is a Cloud workspace. */
export const CLOUD_ISSUER = 'https://cloud.distral.app';

/** What every Cloud workspace has. Its plan's seats are checked by Cloud, not here. */
export const CLOUD_FEATURES: FeatureSet = createFeatureSet({ edition: 'cloud', features: ['member_roles'] });

/** The edition and paid features this server runs with, from how it is set up. */
export function featuresFor(config: Pick<ServerConfig, 'oidc'>): FeatureSet {
  return config.oidc?.issuerUrl === CLOUD_ISSUER ? CLOUD_FEATURES : COMMUNITY_FEATURES;
}

/**
 * Picking spaces for an access token needs the same license as picking them for a member: whoever
 * holds the token can sign in with it. Tokens that already have a limit keep it.
 */
export function assertMayLimitToken(features: FeatureSet, workspaces: string[] | undefined): void {
  if (workspaces && !workspaces.includes('*')) {
    requireFeature(features, 'member_roles', 'Limiting an access token to some spaces');
  }
}
