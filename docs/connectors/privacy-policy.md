# Privacy Policy — Distral Cloud (hosted service)

> **Scope: Distral's hosted service only (Distral Cloud and its directory-listed connectors).** This is not a policy for self-hosted Distral Docs. If you run your own instance under the Apache-2.0 license, you are its operator and these pages don't apply to it; publish your own. The app does not serve these pages.

> **DRAFT for legal review.** Written by an AI assistant from how the software behaves today. Fill in the bracketed fields and have counsel review it before publishing or submitting to any directory.

**Effective date:** `[DATE]`
**Operator:** Distral Docs ("we")
**Contact:** atreyavis@gmail.com

This policy covers the Distral Docs hosted service ("Distral Cloud") and the official connectors that let AI clients such as Claude and ChatGPT reach it. If you connect a client to a Distral Docs server that someone else runs (a self-hosted instance), that operator's policy applies instead, and we receive none of your data.

## What we collect

- **Account data:** your name and email address from the sign-in provider you use, and your role in each workspace.
- **Workspace content:** the pages, revisions, links, comments and proposals that you or AI clients acting for you create. Content is stored as a Git repository per tenant.
- **Connector authorization data:** the OAuth client registration of each AI client you connect, and hashed access and refresh tokens. We never store your sign-in provider's password.
- **Audit and operational logs:** which account or token read or changed what, when, and from which IP address; request IDs and error logs used to keep the service running.

We do not collect the rest of your conversation with an AI client. A client sends us only the tool calls it makes, such as a search query or the text of a page it writes.

## How we use it

To provide the service: authenticate you, store and serve your workspace, show history and audit trails, and keep the service secure and reliable. We do not sell your data, use it for advertising, or use your workspace content to train AI models.

## Sharing

- **Sub-processors** that host and operate the service: `[HOSTING PROVIDER, EMAIL PROVIDER, PAYMENTS PROVIDER]`.
- **Optional AI assistance:** off by default. If a workspace admin turns it on, the text being routed or reconciled is sent to the model provider the admin chooses.
- **Legal requirements:** when required by law, and then only what is required.

The AI client you connect (for example Claude or ChatGPT) receives the tool results it asks for. Its own privacy policy covers what it does with them.

## Retention and deletion

Workspace content and its history are kept until you close the workspace. Deleting a page moves it to the workspace trash, and its earlier versions stay in the workspace's history. Closing a workspace deletes its repository and databases within `[N]` days, and backups within `[N]` days. To have a specific page removed from history, write to atreyavis@gmail.com. Revoking a connector or token stops access immediately.

## Your rights

You can export your workspace at any time, and ask us to access, correct or delete your personal data by writing to atreyavis@gmail.com. `[ADD JURISDICTION-SPECIFIC RIGHTS (GDPR/UK GDPR/CCPA) AS ADVISED BY COUNSEL.]`

## Security

Data is encrypted in transit (TLS). Access tokens are short-lived, refresh tokens rotate, and tokens are stored hashed. Each tenant runs in its own container with its own storage.

## Changes

We'll post changes here and update the effective date. For material changes we'll notify workspace owners by email.
