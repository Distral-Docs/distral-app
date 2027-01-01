# ee/: Distral Enterprise code

Code in this folder is **not** Apache-2.0. It's under the
[Distral Commercial License](LICENSE): you can read, run and change it to develop
and test Distral, and production use needs a Distral Enterprise or Cloud
subscription. Everything outside `ee/` stays Apache-2.0.

## The rules

- **The core never imports `ee/`.** Community builds leave this folder out, so
  Apache-2.0 code under `packages/` and `apps/` must work without it. CI runs
  `node scripts/check-ee-boundary.mjs` to enforce this.
- **`ee/` builds on the core**, through its public packages (`@distral/shared`,
  `@distral/core`), like any other consumer.
- **Paid features are switched on by a feature set, never by build flags.** The
  core names every paid feature in `packages/shared/src/features.ts` and runs with
  `COMMUNITY_FEATURES` (all off). An Enterprise or Cloud server passes the
  feature set its license allows to `createDistralApp(config, { features })`.
  Code that serves a paid feature calls `requireFeature(features, key)`, which
  answers `402 FEATURE_NOT_LICENSED` when it's off.
- **A lapsed license degrades to Community.** It never stops the wiki itself.

## Packages

| Package | What it does |
| --- | --- |
| [`@distral/ee-licensing`](packages/licensing) | Offline Ed25519 license signing/verification (`dst_lic_v1.<claims>.<sig>`), expiry handling, graceful fallback to Community features. |
| [`@distral/ee-permissions`](packages/permissions) | Per-path/glob/role ACL rules (`advanced_permissions`) implementing Apache-2.0 `PageAccessHook` + admin CRUD routes. |
| [`@distral/ee-scim`](packages/scim) | SCIM 2.0 provisioning endpoints (`/scim/v2/*`, `scim_provisioning`) with bearer-token auth and immediate session/PAT revocation on deactivation. |
| [`@distral/ee-sso`](packages/sso) | SSO enforcement policy helpers + SAML 2.0 SP metadata & signed-assertion ACS bridge (`sso_enforcement`). |
| [`@distral/ee-audit`](packages/audit) | NDJSON/CEF audit log export and cursor-tracked SIEM webhook shipping with HMAC signatures (`audit_log_export`). |
| [`@distral/ee-sync`](packages/sync) | Incremental cursor-tracked Confluence/Notion sync engine staging proposals on human locks/local edits + outbound outbox (`external_sync`). |
| [`@distral/ee-server`](packages/server) | `createEnterpriseDistralApp` wiring offline license verification and all commercial packages exclusively through Apache-2.0 hooks. |

Each package's `package.json` says `"license": "SEE LICENSE IN ../../LICENSE"`,
and each source file starts with a line naming the commercial license.

## Adding a paid feature

1. Add its key and display name to `PAID_FEATURES` in
   `packages/shared/src/features.ts`. Keys are stable, because licenses refer
   to them.
2. Put the implementation in a package under `ee/packages/`.
3. Guard its routes and tools with `requireFeature`.
