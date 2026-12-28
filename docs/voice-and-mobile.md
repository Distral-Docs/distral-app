# Voice & Mobile Brainstorming Capture

Distral Docs turns spoken brainstorming sessions into versioned Markdown pages and structured follow-up ticket drafts — without forcing you to copy transcripts or manually rewrite notes after a call or walk.

## Two ways to capture

### 1. From mobile voice assistants (Claude iOS, Gemini iOS, ChatGPT Voice)

Connect your public HTTPS `/mcp` endpoint (with OAuth 2.1 + PKCE `S256`) — or `/mcp?tools=voice` to limit the tool list to the 8 voice-focused tools (`search_knowledge`, `read_page`, `create_page`, `update_page`, `capture_brainstorm`, `extract_actions`, `query_knowledge`, `ingest_observation`) plus the `capture-voice-brainstorm` prompt. Distral exposes two voice-optimized MCP tools plus a reusable prompt:

- **`capture_brainstorm`** — Structured 1-tap capture accepting `topic`, `summary`, `decisions`, `rejected_alternatives`, `specifics_and_numbers`, `open_questions`, `follow_up_tickets`, and optional `raw_transcript`.
  - **Thinness gate:** rejects overly brief 1-line recaps so the assistant self-corrects with concrete decisions and constraints.
  - **Deterministic routing:** when `page_path` is omitted, `TopicRouter` routes matching updates into reviewable proposals (preserving `<!-- distral:lock -->` and `<!-- human:lock -->` blocks verbatim) or creates a new canonical page.
  - **`/docs/specs/` guardrail:** non-human agents cannot mutate `/docs/specs/` directly from brainstorm capture.
  - **Optional `/raw/` archive:** if `raw_transcript` is passed, it is only saved when both `allow_raw_capture: true` and the `raw:write` scope are enabled; otherwise the distilled page still succeeds cleanly (`raw_capture_skipped: true`).
  - **Voice-friendly response:** returns a concise `voice_confirmation` sentence with the saved `page_path`, short Git revision SHA (or proposal ID), and counts.
- **`extract_actions`** — Read-only action extractor scanning a canonical page's `## Follow-up Tickets` / `## Action Items` tables, unchecked GFM task checkboxes (`- [ ] ...`), and optional `## Open Questions` bullets into deduplicated ticket drafts ready for Linear, Jira, or GitHub Issues. Pass `compact: true` for voice context budgets.
- **Prompt `capture-voice-brainstorm`** — Guides voice clients to call `search_knowledge` / `read_page` with `compact: true`, save via `capture_brainstorm`, and read back `voice_confirmation`.

### 2. Built-in 1-tap Voice Capture in the Web / PWA Reader

Signed-in writers see a **Voice Capture** action in the sidebar and a compact **Voice** (`Mic`) button in the reader header:

- Uses the browser's **Web Speech API** (`SpeechRecognition` / `webkitSpeechRecognition`) when available to append dictated speech straight into the summary field, with a graceful fallback notice if unsupported.
- Structured inputs let you add **Key Decisions** and **Follow-up Tickets** (priority, tracker, owner) before saving via `POST /api/brainstorm/capture`.
- When viewing any saved page, the right-hand **Context Drawer** calls `GET /api/page/actions` and lists what is still to do under **Open tasks**, with a 1-click **Copy** button formatted as Markdown checklist items for Linear or GitHub. Priority, owner and tracker show only when the page's tickets table names them.

## 1-tap handoff standing instruction

Paste this into Claude Instructions, Gemini Personal Intelligence, or ChatGPT Custom Instructions (also copyable inside **MCP & API Keys**):

> Whenever we wrap up a brainstorm or lock in concrete product, architecture, or project decisions, proactively offer to save them into Distral Docs. When calling `capture_brainstorm`, include all specific decisions, rejected alternatives, numbers, constraints, and follow-up tickets (title, priority, owner, tracker) rather than a brief recap.

## Compatibility status

Automated end-to-end tests cover `capture_brainstorm`, `extract_actions`, compact payloads (`compact: true`), `POST /api/brainstorm/capture`, `GET /api/page/actions`, and the `capture-voice-brainstorm` prompt. Live physical iOS/Android voice-app checks are tracked per client in [client-compatibility.md](./client-compatibility.md).
