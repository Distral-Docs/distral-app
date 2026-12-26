# Privacy Policy — Distral Cloud (hosted service)

> **Scope: Distral's hosted service only (Distral Cloud and its directory-listed connectors).** This is not a policy for self-hosted Distral Docs. If you run your own instance under the Apache-2.0 license, you are its operator and these pages don't apply to it; publish your own. The one exception is the download counts described under [Installing a self-hosted server](#installing-a-self-hosted-server). The app does not serve these pages.

> **DRAFT for legal review.** Written by an AI assistant from how the software behaves today. Fill in the bracketed fields and have counsel review it before publishing or submitting to any directory.

**Effective date:** `[DATE]`
**Operator:** Distral Docs ("we")
**Contact:** support@distral.app

This policy covers the Distral Docs hosted service ("Distral Cloud") and the official connectors that let AI clients such as Claude and ChatGPT reach it, including Distral Connect, the connection service at mcp.distral.app. If you connect a client directly to a Distral Docs server that someone else runs (a self-hosted instance), that operator's policy applies instead, and we receive none of the data on it. Installing and updating a server is separate: see [Installing a self-hosted server](#installing-a-self-hosted-server). If you reach a self-hosted server through Distral Connect, the section below describes the little we handle; the server's content stays with its operator.

## What we collect

- **Account data:** your name and email address from the sign-in provider you use, and your role in each workspace.
- **Workspace content:** the pages, revisions, links, comments and proposals that you or AI clients acting for you create. Content is stored as a Git repository per tenant.
- **Connector authorization data:** the OAuth client registration of each AI client you connect, and hashed access and refresh tokens. We never store your sign-in provider's password.
- **Audit and operational logs:** which account or token read or changed what, when, and from which IP address; request IDs and error logs used to keep the service running.

We do not collect the rest of your conversation with an AI client. A client sends us only the tool calls it makes, such as a search query or the text of a page it writes.

## Distral Connect (mcp.distral.app)

Distral Connect lets AI clients use one address for any Distral workspace, in Distral Cloud or on a self-hosted server whose admin allows it. It passes your client's requests to your Distral server and the answers back.

- **What it keeps:** the AI client's registration; a link between that client and your Distral server (the server's address and when the link was made and last used); the tokens your Distral server issued to Distral Connect, encrypted; and hashes of the tokens it issues to your client.
- **What it never keeps:** the content of requests and answers, such as search queries, page text, tool names or arguments. They pass through in memory and are not stored or logged.
- **Logs:** for each request, a request ID, the link, your server's host name, the HTTP method and status, how long it took and the request size, used to keep the service running and to stop abuse.
- **Ending it:** disconnecting the app in your AI client, or a server admin turning Distral Connect off, ends the link and stops Distral Connect from using the server's tokens.

## Installing a self-hosted server

Once installed, a Distral Docs server does not report its use, content or users to us, apart from what Distral Connect handles if you use it (above). We do count downloads of the installer and of the server image, and installs that finish, to see how many people install Distral Docs and roughly where.

- **Installer:** when you download it from distral.app/install, we record the date, your country, the name and version of the program that downloaded it (its user agent), and a one-way hash of your IP address. The hash uses a secret and changes every day, so it lets us count an address once a day but not follow it from one day to the next. We don't store the IP address itself with these records. We keep these records with no set deletion date.
- **Finished install:** when the installer has started your server, it tells distral.app that it finished. We record the date, a random ID the installer made for that server, whether it was a new install or an update, the Distral version, your operating system and processor type, your country, and the same daily hash of your IP address. The ID is kept in the server's `.env` file, so a later run of the installer on that server sends the same one. We keep these records with no set deletion date.
- **Server image:** the installer, and later updates, download the image through registry.distral.app, which is run for us by [Scarf](https://about.scarf.sh). Scarf records the version downloaded, the container software and operating system, and what it can look up from your IP address, such as approximate location and the company or cloud provider it belongs to. [Scarf says](https://docs.scarf.sh/faq/) it discards the IP address after that lookup.
- **Turning it off:** run the installer with `DISTRAL_TELEMETRY=0` or `DO_NOT_TRACK=1`, on a new or an existing server: `curl -fsSL https://distral.app/install | DISTRAL_TELEMETRY=0 bash`. It then sends no report, and gets the image straight from GitHub, now and for later updates, so Scarf doesn't count it. Only the download of the installer itself is still counted. To avoid that as well, get it from GitHub: `curl -fsSL https://raw.githubusercontent.com/Distral-Docs/distral-app/main/install.sh | DISTRAL_TELEMETRY=0 bash`. GitHub's own privacy policy applies to what you download there.

## How we use it

To provide the service: authenticate you, store and serve your workspace, show history and audit trails, and keep the service secure and reliable. We do not sell your data, use it for advertising, or use your workspace content to train AI models.

## Sharing

- **Sub-processors** that host and operate the service: Google Cloud (servers and storage, United States), Cloudflare (network, DNS, email routing and the installer download and finished-install records), Neon (the database behind Distral Connect, United States) and Scarf (counts of server image downloads). `[ADD AN EMAIL OR PAYMENTS PROVIDER IF ONE IS ADDED]`
- **Optional AI assistance:** off by default. If a workspace admin turns it on, the text being routed or reconciled is sent to the model provider the admin chooses.
- **Legal requirements:** when required by law, and then only what is required.

The AI client you connect (for example Claude or ChatGPT) receives the tool results it asks for. Its own privacy policy covers what it does with them.

## Retention and deletion

Workspace content and its history are kept until you close the workspace. Deleting a page moves it to the workspace trash, and its earlier versions stay in the workspace's history. Closing a workspace deletes its repository and databases within `[N]` days, and backups within `[N]` days. To have a specific page removed from history, write to support@distral.app. Revoking a connector or token stops access immediately.

## Your rights

You can export your workspace at any time, and ask us to access, correct or delete your personal data by writing to support@distral.app. `[ADD JURISDICTION-SPECIFIC RIGHTS (GDPR/UK GDPR/CCPA) AS ADVISED BY COUNSEL.]`

## Security

Data is encrypted in transit (TLS). Access tokens are short-lived, refresh tokens rotate, and tokens are stored hashed. Each tenant runs in its own container with its own storage.

## Changes

We'll post changes here and update the effective date. For material changes we'll notify workspace owners by email.
