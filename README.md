# Mirro — Realtime Collaborative Whiteboard with an AI Facilitator

Mirro is an infinite collaborative whiteboard where teams run retrospectives, brainstorming sessions, and system design workshops concurrently — with conflict-free realtime syncing, seamless offline merging, sub-2-second loading on 2,000-object boards, and an asynchronous AI facilitator whose outputs land as normal, synced, undoable CRDT edits.

> [!NOTE]
> **Current Repository Status:** Architecture & Tech Stack finalized. No application code has been written yet.  
> See **[ARCHITECTURE.md](./ARCHITECTURE.md)** for the full multi-service blueprint, CRDT conflict-resolution walkthrough, persistence & compaction strategy, Redis Pub/Sub scaling, and universal AI undo design.

---

## Feature Matrix

### Mandatory Requirements (M1–M6)
- **M1 — Workspaces & Permissions:** Auth (JWT + Argon2id), workspaces, boards, share links, and server-side RBAC (`owner`, `editor`, `commenter`, `viewer`) enforced on both REST API and WebSocket sync frames.
- **M2 — Infinite Canvas:** Pan & zoom, sticky notes, rectangles, ellipses, standalone text, anchored connectors, named frames, select/multi-select/move/resize, and per-user undo/redo.
- **M3 — Realtime Collaboration:** Yjs CRDT sync, live cursors & names, 10+ concurrent editors without conflicts, IndexedDB offline editing with delta merge on reconnect.
- **M4 — Persistence & History:** PostgreSQL snapshot + incremental update log, distributed snapshot compaction, CRDT-safe version history restore, and **< 2s load time for 2,000-object boards**.
- **M5 — Comments & Notifications:** Threaded comments anchored to objects, `@mentions`, and realtime SSE notifications.
- **M6 — AI Facilitator (Async, Synced & Undoable):**
  - **(a) Cluster Sticky Notes:** Group selected stickies into labelled theme frames with non-overlapping layout.
  - **(b) Text to Diagram:** Turn natural-language prompts into editable shapes and connectors.
  - **(c) Board Summary:** Synthesize the board into a summary and action items.
  - Progress streamed via SSE; results commit as a normal CRDT edit that is synced to everyone and undoable.

### Good-to-Have & Bonus Features (All In Scope)
- **G1 — Exports & Templates:** Export boards to **PNG**, **SVG**, and **PDF**. Starter templates for **Retrospective** and **User Journey**.
- **G2 — 2,000-Object Performance:** Smooth 60 FPS panning/zooming via `rbush` spatial indexing, frustum culling, and Level-of-Detail (LOD) rendering.
- **Bonus — Multi-Instance Scaling:** Realtime sync scaled across **2+ sync server instances** via **Redis Pub/Sub**.
- **Bonus — AI System Design Critique:** Reviews the board architecture and posts anchored threaded comments.
- **Bonus — Voice to Sticky Notes:** Dictate ideas into CRDT sticky notes (Web Speech API live dictation + audio transcription fallback).

---

## Finalized Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Monorepo** | All-TypeScript (`pnpm` workspaces + Turborepo) |
| **Web Client** | Next.js (App Router), React 19, TypeScript, Tailwind CSS |
| **Canvas Engine** | Custom HTML5 2D Canvas + `rbush` R-tree spatial index |
| **CRDT & Offline** | `yjs`, `y-protocols`, `y-indexeddb` |
| **API Service** | Fastify, Zod, Drizzle ORM, `pg`, Argon2id, JWT, SSE |
| **Sync Server** | Node.js `ws`, `yjs`, `y-protocols`, `ioredis` (Redis Pub/Sub across 2+ instances) |
| **AI Worker** | BullMQ + Redis 7, Vercel AI SDK (defaulting to **Gemini** via `@ai-sdk/google`, swappable to OpenAI/Anthropic/Groq), `dagre` / `elkjs` |
| **Data Stores** | PostgreSQL 16 (`BYTEA` snapshots & updates + relational tables) & Redis 7 |
| **Edge Proxy & Infra** | Nginx / Caddy + Docker Compose |

---

## High-Level Architecture

```mermaid
flowchart LR
    B["Browser Clients (Canvas + Yjs + IndexedDB)"] --> P["Nginx / Caddy Reverse Proxy"]
    P -->|"/"| W["apps/web (Next.js)"]
    P -->|"/api/*"| A["services/api (Fastify + SSE)"]
    P -->|"/ws/*"| S1["services/sync-1 (Yjs WS)"]
    P -->|"/ws/*"| S2["services/sync-2 (Yjs WS)"]
    A --> PG[("PostgreSQL 16")]
    A --> R[("Redis 7 (Pub/Sub + BullMQ)")]
    A -->|"Internal CRDT Gateway"| S1
    S1 <-->|"Binary Pub/Sub"| R
    S2 <-->|"Binary Pub/Sub"| R
    S1 --> PG
    S2 --> PG
    AI["services/ai-worker (BullMQ + AI SDK)"] <--> R
    AI --> LLM["Gemini / OpenAI / Anthropic / Groq"]
    AI -->|"Internal CRDT Gateway"| S1
```

For full sequence diagrams, CRDT data structures, compaction rules, and universal AI undo details, see [ARCHITECTURE.md](./ARCHITECTURE.md).

---

## Automated Evaluation Test Hooks

Enabled via `ENABLE_EVAL_HOOKS=true` (returns `404` when disabled). All object mutations route through the **exact same live Yjs CRDT** used by browser clients:

| Method | Endpoint | Auth | Response / Notes |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/eval/session` | None (env-gated) | Creates a board with 4 users and returns `{"board_id", "owner_token", "editor_token", "commenter_token", "viewer_token"}` |
| `GET` | `/api/boards/{board_id}/objects` | `Authorization: Bearer <token>` | Returns `{"objects": [{"id", "type", "x", "y", "w", "h", "text", ...}]}` |
| `POST` | `/api/boards/{board_id}/objects` | `Authorization: Bearer <token>` (`owner`/`editor`) | Body: `{"type": "sticky\|rect\|ellipse\|text\|connector\|frame", "x", "y", "w", "h", "text"}` → returns `{"id"}` |
| `PATCH` | `/api/boards/{board_id}/objects/{id}` | `Authorization: Bearer <token>` (`owner`/`editor`) | Updates object fields via the live CRDT and broadcasts to all browsers |

---

## Planned Monorepo Layout

```text
mirro/
├── ARCHITECTURE.md      # Detailed system design (present)
├── README.md            # Project overview (present)
├── apps/
│   └── web/             # Next.js + custom HTML5 2D Canvas + rbush
├── services/
│   ├── api/             # Fastify REST, RBAC, comments, SSE, eval hooks
│   ├── sync/            # WebSocket Yjs sync server + Redis Pub/Sub + compaction
│   └── ai-worker/       # BullMQ AI facilitator + Vercel AI SDK + layout engine
├── packages/
│   └── shared/          # Shared Zod schemas, Yjs helpers, WS protocol, templates
└── infra/
    └── nginx/           # Edge proxy routing /, /api/*, /ws/*
```

---

## Implementation Roadmap

1. **Foundation & Shared Schema** — Monorepo scaffolding, Docker Compose (Postgres + Redis), `packages/shared`, DB migrations.
2. **API, Auth & Eval Hooks** — Fastify service, workspaces/boards/RBAC/share links, eval endpoints.
3. **Realtime Sync & Persistence** — Yjs WebSocket server, Redis Pub/Sub scaling (`sync-1`/`sync-2`), snapshot compaction, version restore.
4. **Canvas 2D Engine & Collaboration UI** — Infinite canvas, `rbush` culling + LOD, all primitives, inline editing, offline IndexedDB, cursors, undo/redo.
5. **Comments, Mentions & Notifications** — Anchored threads, `@mentions`, SSE notification stream.
6. **AI Facilitator & Universal Undo** — Cluster stickies, text-to-diagram, board summary, system design critique, voice-to-stickies, two-layer AI undo.
7. **Exports, Templates & Verification** — PNG/SVG/PDF export, templates, multi-browser concurrency & 2,000-object load benchmarks.

---

## Key Walkthrough Topics Covered in `ARCHITECTURE.md`

- **CRDT Conflict Resolution:** Per-key Lamport LWW in `Y.Map`, character-level YATA merging in `Y.Text`, offline State Vector delta merge.
- **Snapshots & Incremental Updates:** Hybrid PostgreSQL `BYTEA` snapshots + append-only update log with Redis-locked `Y.mergeUpdates` compaction and forward-diff restore.
- **AI Edits Undoable for Everyone:** Tagged `MSG_SYNC_AI_EDIT` frames integrated with every active client's `Y.UndoManager`, plus persistent `aiHistory` inverse receipts in the `Y.Doc` for late joiners.
