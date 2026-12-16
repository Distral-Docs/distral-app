# Security policy

## Reporting a vulnerability

Please report security problems **privately**, not in public issues, pull requests or discussions.

Use GitHub's private vulnerability reporting: **[Report a vulnerability](https://github.com/Distral-Docs/distral-app/security/advisories/new)** (the "Security" tab → "Report a vulnerability"). Only the maintainers can see the report.

If you can't use GitHub, email **security@distral.app** instead. Don't put exploit details in other channels.

Please include:

- what an attacker can do, and what they need first (an account? a role? network access?);
- the version (`/health` shows it) and how Distral is deployed;
- steps to reproduce, or a proof of concept;
- whether you would like to be credited.

## What happens next

- We confirm we received the report within **3 working days**.
- We tell you whether we can reproduce it, and how severe we think it is, within **10 working days**.
- Fixes ship as a patch release as soon as they are ready, outside the monthly release cycle (see [docs/releasing.md](docs/releasing.md)). We publish a GitHub Security Advisory with the fix and credit you unless you'd rather we didn't.
- Please give us **90 days** from your report, or until a fix is released if that is sooner, before you publish details.

## Supported versions

| Version | Security fixes |
| --- | --- |
| Latest minor release (e.g. `0.3.x`) | Yes |
| The minor before it, for 3 months after the next minor ships | Yes |
| Older releases | No; please upgrade |

## Scope

In scope: this repository's server, web app, MCP endpoint, OAuth/OIDC sign-in, Docker image and release artefacts.

Out of scope: findings that need a compromised host or a malicious administrator; denial of service by sending large amounts of traffic; reports from automated scanners without a demonstrated impact; problems in third-party dependencies that are already public (we track those through Renovate and Trivy, but tell us if one is exploitable in Distral).

## Verifying releases

Release images are signed with [Sigstore cosign](https://docs.sigstore.dev/) (keyless, from this repository's GitHub Actions) and carry an SBOM and SLSA provenance:

```bash
cosign verify ghcr.io/distral-docs/distral-app:0.2.0 \
  --certificate-identity-regexp '^https://github.com/Distral-Docs/distral-app/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

docker buildx imagetools inspect ghcr.io/distral-docs/distral-app:0.2.0 --format '{{ json .SBOM }}'
docker buildx imagetools inspect ghcr.io/distral-docs/distral-app:0.2.0 --format '{{ json .Provenance }}'
```

The SBOM and provenance are also attached to each GitHub Release.
