# Simulated work

`npm run simulate` runs two small companies' work through Distral and reports what broke. Each gets a throwaway server from your build on a new data folder. The simulation does the work through the same doors people and assistants use (MCP with OAuth sign-in, the REST API, a real browser) and deletes everything afterwards. It never touches another server or an existing wiki, and uses no outside services.

```bash
npm run build
npm run simulate                                 # everything
npm run simulate -- --only chats,graph           # some scenarios
npm run simulate -- --company queuebird          # one company
npm run simulate -- --no-browser                 # without Chromium
npm run simulate -- --seed 7                     # a different busy month
npm run simulate -- --report /tmp/simulation.md  # also write a report
npm run simulate -- --snapshots /tmp/stages       # keep a copy of the wiki after each scenario
npm run simulate -- --keep-data                  # keep the wiki to look around in
```

The browser scenario needs Chromium once: `npx playwright install chromium`. The command exits with 1 when anything didn't hold. CI runs it on every pull request and puts the table in the job summary.

## Harborlight, a boat-tour company

Harborlight covers what people do in Distral, one kind of work at a time. It makes a booking app for boat tours. Maya founded it (owner). Tomás and Priya are editors. Lena is a contractor who writes in `sales` and can read `handbook`. Ken may only read. Maya's Claude and Priya's ChatGPT are connected through sign-in, and Tomás's coding agent uses an access token. A stand-in identity provider signs them all in.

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

## Queuebird, a tech company

Queuebird sells background jobs as an API. Its story shows how documentation evolves over two years when nobody sits down to write it: people brainstorm and build in whatever assistant they like, then ask it to write down what came out. Nadia uses Claude and Claude Code, Omar uses Codex, Jia uses Gemini CLI and Cursor, and later Sofia joins with OpenCode and Ravi with ChatGPT. All of them sign in to the same Distral.

| Chapter | What happens to the docs |
| --- | --- |
| `prototype` | The first brainstorms and coding sessions become a product note, a decision, an architecture page, an API spec and reference |
| `customers` | Customers lose jobs, so the biggest decision is reversed. A quickstart, a changelog written by CI, and a fact that changes on several pages |
| `outage` | A postmortem, a runbook, action items another assistant picks up, two assistants that disagree about a number |
| `team` | Two assistants document the same thing, the platform docs move to a new folder, and support joins with limited access |
| `v2` | Version 2 replaces the API reference, the quickstart and, once more, the decision about where jobs live |

The assistants are scripted, so a run needs no model and gives the same result each time. They follow the skills that ship in `plugins/`: search first, change the page that is there, and only then write a new one. They are never told which page to change; `Sessions` in `e2e/simulation/queuebird/session.ts` checks that search leads them to it.

After every chapter someone who wasn't in those sessions asks their own assistant, for example, where jobs are stored. The answer changes three times over the story, and the docs have to give the current one. The report ends with a table of how the wiki grew and which tools wrote it.

The chapters build on each other, so `--only outage` also runs the ones before it.

## After every scenario

The simulation checks what must be true of any wiki: the Git repository has no leftovers, page ids are unique, every page's workspace is its folder, the page list and graph match the files on disk, no link is broken that nobody broke on purpose, the audit chain is unbroken, and the server logged no internal errors.

## Adding to it

Harborlight's scenarios are in `e2e/simulation/scenarios/`, one file each, listed in `run.ts`. Queuebird's chapters are in `e2e/simulation/queuebird/`, listed in `company.ts`. Write a check as a sentence that should be true (`check.that('A moved page keeps its history', …)`); a failed one is reported and the scenario goes on, so one run shows every problem. A Harborlight scenario must work on its own with `--only`, so it creates the pages it needs.

A bug found here also gets a small unit test next to the code it was in. `packages/core/test/simulation-findings.test.ts` has the first ones.
