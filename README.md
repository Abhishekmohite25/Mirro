# Mirro — Realtime Collaborative Whiteboard with an AI Facilitator

Mirro is an infinite collaborative whiteboard where teams run retrospectives, brainstorming sessions, and system design workshops concurrently — with conflict-free realtime syncing, seamless offline merging, sub-2-second loading on 2,000-object boards, and an asynchronous AI facilitator whose outputs land as normal, synced, undoable CRDT edits.

See **[ARCHITECTURE.md](./ARCHITECTURE.md)** for the complete system design, CRDT conflict-resolution walkthrough, persistence & compaction strategy, Redis Pub/Sub scaling, and two-layer universal AI undo architecture.

---

## Implemented Feature Matrix

### Mandatory Requirements (M1–M6)
- **M1 — Workspaces & Permissions:** Argon2id + JWT auth, workspaces, boards, role-scoped share links (with expiration & revocation), and server-side RBAC (`owner`, `editor`, `commenter`, `viewer`) enforced on **both** Fastify REST API and WebSocket sync frames (`FORBIDDEN_READ_ONLY`).
- **M2 — Infinite Canvas:** Custom HTML5 2D Canvas with pan & cursor-centered zoom, sticky notes, rectangles, ellipses, standalone text, auto-anchored connectors, named frames (moving children together), single/multi/marquee selection, 8-handle resize, inline `<textarea>` `Y.Text` editing, and per-user `Y.UndoManager` undo/redo.
- **M3 — Realtime Collaboration:** Yjs CRDT sync, live awareness cursors/names/selections, 10+ concurrent editors without conflicts, IndexedDB offline editing (`y-indexeddb`) with State Vector delta merge on reconnect.
- **M4 — Persistence & History:** PostgreSQL `BYTEA` snapshots + append-only update log (`0001_init.sql` + Drizzle ORM), Redis-locked `Y.mergeUpdates` compaction, CRDT-safe forward-diff version restore, and **< 2s load time for 2,000-object boards**.
- **M5 — Comments & Notifications:** Threaded comments anchored to canvas objects, `@mentions` parser, unread comment pin badges on canvas, and realtime SSE notifications.
- **M6 — AI Facilitator (Async, Synced & Undoable):**
  - **(a) Cluster Sticky Notes:** Groups selected/all stickies into non-overlapping labelled theme frames.
  - **(b) Text to Diagram:** Turns natural-language prompts (e.g. *"draw the architecture of a URL shortener"*) into editable shapes & anchored connectors laid out with Dagre.
  - **(c) Board Summary:** Synthesizes themes, decisions, and prioritized action items into a summary frame + side panel.
  - Progress streamed via SSE; commits atomically via `MSG_SYNC_AI_EDIT` + collaborative `aiHistory` receipts so **every editor (including late joiners)** can undo AI edits.

### Good-to-Have & Bonus Features (All Implemented)
- **G1 — Exports & Templates:** Client-side export to **PNG** (2x HiDPI), **SVG** (deterministic XML), and **PDF** (`pdf-lib`). Starter templates for **Sprint Retrospective** and **User Journey Map**.
- **G2 — 2,000-Object Performance:** `rbush` R-tree spatial index (STR bulk loading), viewport frustum culling, dirty-flag `requestAnimationFrame` loop, and 3-tier Level-of-Detail (LOD) rendering.
- **B1 — Multi-Instance Scaling:** Two stateless `services/sync` instances (`sync-1`, `sync-2`) behind Nginx relaying binary Yjs frames over Redis Pub/Sub (`messageBuffer`) with 16-byte `instanceId` echo suppression.
- **B2 — AI System Design Critique:** Reviews board architecture nodes and posts anchored threaded comments attributed to **Mirro AI**.
- **B3 — Voice to Sticky Notes:** Live dictation (Web Speech API) + Gemini audio transcription fallback into synced, undoable sticky notes.

---

## Quick Start

### Option A — Full Production Stack (Docker Compose)

```bash
cp .env.example .env
# Optional: set GOOGLE_GENERATIVE_AI_API_KEY (or another provider) in .env
docker compose up --build
```

Nginx serves everything from `http://localhost`:
- `/` → `apps/web` (Next.js 15)
- `/api/*` → `services/api` (Fastify REST + SSE)
- `/ws/*` → `sync-1:4001` & `sync-2:4002` (Yjs WebSocket cluster via Redis Pub/Sub)

### Option B — Local Development (No Docker Required)

```bash
pnpm install
pnpm build

# Terminal 1: starts API (:4000, eval hooks ON), sync-1 (:4001), sync-2 (:4002), and AI worker
pnpm dev:backend

# Terminal 2: starts Next.js frontend (:3000)
pnpm --filter @mirro/web dev
```

Open `http://localhost:3000`, register an account, and create a board or pick a starter template.

---

## Automated Evaluation Test Hooks

Enabled via `ENABLE_EVAL_HOOKS=true` (returns `404` when disabled). All object mutations route through the **live Yjs CRDT** so connected browsers see changes immediately:

| Method | Endpoint | Auth | Response |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/eval/session` | None (env-gated) | `{"board_id", "owner_token", "editor_token", "commenter_token", "viewer_token"}` |
| `GET` | `/api/boards/{board_id}/objects` | `Bearer <token>` | `{"objects": [{"id", "type", "x", "y", "w", "h", "text", ...}]}` |
| `POST` | `/api/boards/{board_id}/objects` | `Bearer <token>` (`owner`/`editor`) | Body: `{"type", "x", "y", "w", "h", "text"}` → `{"id"}` |
| `PATCH` | `/api/boards/{board_id}/objects/{id}` | `Bearer <token>` (`owner`/`editor`) | Updates fields via live CRDT & broadcasts |

---

## Verification & Benchmarks

```bash
# Build all packages, services, and Next.js web app
pnpm build

# Type-check entire monorepo
pnpm typecheck

# Run all package unit & integration test suites
pnpm test

# Run full-stack E2E test (10 concurrent WS editors across sync-1/sync-2 + REST hooks + AI undo)
pnpm test:e2e

# Run 2,000-object cold load + rbush culling benchmark (< 2,000ms target)
pnpm bench:2000
```

---

## Monorepo Layout

```text
├── apps/
│   └── web/             # Next.js 15, React 19, Tailwind, HTML5 2D Canvas + rbush + exporters
├── services/
│   ├── api/             # Fastify REST, RBAC, Drizzle ORM, comments, SSE, eval hooks
│   ├── sync/            # Node ws + Yjs rooms + Redis Pub/Sub + compaction + internal gateway
│   └── ai-worker/       # BullMQ worker + Vercel AI SDK (Gemini default) + Dagre layouts
├── packages/
│   └── shared/          # Zod schemas, CRDT helpers, binary WS protocol, RBAC, templates
├── infra/
│   └── nginx/           # Edge proxy routing /, /api/*, /ws/* (blocking /internal/*)
├── scripts/
│   └── dev-local.ts     # Single-command local backend runner (no Docker required)
├── tests/
│   └── e2e-integration.test.ts  # 10-editor concurrency, offline merge, AI undo & 2k benchmark
└── docker-compose.yml   # Full multi-service stack (proxy, web, api, sync-1/2, ai-worker, pg, redis)
```

---

## Walkthrough Quick Reference

- **CRDT Conflict Resolution:** Per-key Lamport LWW in `Y.Map`, character-level YATA merging in `Y.Text` (`applyTextDiff`), and State Vector delta sync on offline reconnect (`packages/shared/src/crdt.ts`).
- **Snapshots & Incremental Updates:** Hybrid PostgreSQL `BYTEA` `board_snapshots` + append-only `board_updates` with Redis-locked `Y.mergeUpdates` compaction and CRDT-safe forward-diff restore (`services/sync/src/storage/postgres.ts`).
- **Universal AI Undoability:** Tagged `MSG_SYNC_AI_EDIT` binary frames bracketed by `undoManager.stopCapturing()` for active editors, plus persistent `aiHistory` inverse receipts inside the `Y.Doc` for late joiners (`services/sync/src/rooms/room-manager.ts`, `apps/web/src/collab/provider.ts`).
