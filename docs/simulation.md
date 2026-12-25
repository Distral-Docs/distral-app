# Simulated work

`npm run simulate` runs a small company's work through Distral and reports what broke. It starts a throwaway server from your build on a new data folder, does the work through the same doors people and assistants use (MCP with OAuth sign-in, the REST API, a real browser), and deletes everything afterwards. It never touches another server or an existing wiki, and uses no outside services.

```bash
npm run build
npm run simulate                                 # everything
npm run simulate -- --only chats,graph           # some scenarios
npm run simulate -- --no-browser                 # without Chromium
npm run simulate -- --seed 7                     # a different busy month
npm run simulate -- --report /tmp/simulation.md  # also write a report
npm run simulate -- --keep-data                  # keep the wiki to look around in
```

The browser scenario needs Chromium once: `npx playwright install chromium`. The command exits with 1 when anything didn't hold. CI runs it on every pull request and puts the table in the job summary.

## The company

Harborlight makes a booking app for boat tours. Maya founded it (owner). Tomás and Priya are editors. Lena is a contractor who writes in `sales` and can read `handbook`. Ken may only read. Maya's Claude and Priya's ChatGPT are connected through sign-in, and Tomás's coding agent uses an access token. A stand-in identity provider signs them all in.

## What they do

| Scenario | What it covers |
| --- | --- |
| `connect` | OAuth discovery, registration, PKCE and consent; access tokens; toolsets; what a revoked or wrong credential gets |
| `chats` | Messy chats captured into pages, routed onto existing ones or new ones, in English, German and Japanese; search afterwards |
| `graph` | Decisions, specs and runbooks with typed properties and relations; what a wrong one hears back; the graph |
| `together` | Edits at the same time, stale writes, suggestions, merges, locked sections, verification |
| `reorganise` | Moving, renaming, deleting, restoring and replacing pages, with links, comments, share links and suggestions following |
| `discussion` | Comments, replies, mentions, notifications, watching |
| `permissions` | What the contractor and the reader can see and change, through every door |
| `facts` | Assistants reporting facts that disagree, and a person settling it |
| `import` | A notes vault in, an export out, and the export back in |
| `integrations` | Signed webhooks, images, share links |
| `web` | A day in the web app, on a desktop and on a phone |
| `month` | About 170 random creates, edits, moves, deletes, restores and simultaneous saves, compared with a model |
| `crash` | The server killed in the middle of writes, then started again |

After every scenario it also checks what must be true of any wiki: the Git repository has no leftovers, page ids are unique, every page's workspace is its folder, the page list and graph match the files on disk, no link is broken that nobody broke on purpose, the audit chain is unbroken, and the server logged no internal errors.

## Adding to it

Scenarios are in `e2e/simulation/scenarios/`, one file each, listed in `run.ts`. Write a check as a sentence that should be true (`check.that('A moved page keeps its history', …)`); a failed one is reported and the scenario goes on, so one run shows every problem. A scenario must work on its own with `--only`, so it creates the pages it needs.

A bug found here also gets a small unit test next to the code it was in. `packages/core/test/simulation-findings.test.ts` has the first ones.
