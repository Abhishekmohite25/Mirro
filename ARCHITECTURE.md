# Mirro — System Architecture & Technical Design

> **Status:** Design & Tech Stack Finalized (No implementation code yet)  
> **Scope:** All Mandatory (M1–M6), Good-to-Have (G1–G2), and Bonus (+30 pts) requirements  
> **Companion Document:** [README.md](./README.md)

This document defines the complete multi-service architecture, data models, CRDT conflict-resolution guarantees, persistence strategy, horizontal scaling design, AI facilitator pipeline, and verification plan for **Mirro** — a realtime collaborative infinite whiteboard with an AI facilitator.

---

## 1. Overview & Requirement Mapping

Mirro enables teams to run retrospectives, brainstorming sessions, and system design workshops concurrently with zero lost edits, full offline merge support, sub-2-second loading of 2,000-object boards, and an asynchronous AI facilitator whose changes behave as first-class, collaborative, undoable CRDT edits.

### Requirements & Evaluation Checklist Mapping

| Req ID | Requirement | Eval Area (Pts) | Architectural Mechanism |
| :--- | :--- | :--- | :--- |
| **M1** | Workspaces, boards, auth, roles (`owner`, `editor`, `commenter`, `viewer`), share links | Auth & permissions (10) | `services/api` JWT + RBAC middleware AND `services/sync` WebSocket frame-level write gate backed by PostgreSQL + Redis role cache |
| **M2** | Infinite pan/zoom; shapes, sticky notes, text, connectors, frames; select, move, resize; per-user undo/redo | Canvas (15) | Custom HTML5 2D Canvas engine in `apps/web` + `rbush` R-tree + `Y.UndoManager` scoped to `LOCAL_USER_ORIGIN` |
| **M3** | CRDT sync, live cursors/names, 10+ concurrent editors without conflicts, offline edit merge | Realtime sync & presence (20) | `yjs` `Y.Doc` + `y-protocols/awareness` + `y-indexeddb` offline persistence + State Vector (`SyncStep1`/`SyncStep2`) delta merge |
| **M4** | Snapshot compaction, version history with restore, 2,000-object board loads in < 2s | Offline, reconnect, history (12) + Performance (8) | PostgreSQL `board_snapshots` + `board_updates` (`BYTEA`), distributed compaction via `Y.mergeUpdates`, binary WS initial sync, diff-based CRDT-safe restore |
| **M5** | Comments & `@mentions` on objects, notifications | Comments (5) | Relational `comments` & `notifications` tables in PostgreSQL, `@mention` parser in `services/api`, realtime push via SSE |
| **M6** | AI Facilitator: (a) cluster stickies, (b) text-to-diagram, (c) board summary + action items; async with progress; synced & undoable | AI facilitator (20) | BullMQ + Redis queue, `services/ai-worker`, Vercel AI SDK (Gemini default, pluggable), SSE progress, internal CRDT gateway + tagged `MSG_SYNC_AI_EDIT` + `aiHistory` receipts |
| **G1** | Export PNG, SVG, PDF; Templates (retro, user journey) | Engineering / Bonus polish | Client-side offscreen HiDPI PNG canvas, deterministic SVG serializer, PDF renderer (`pdf-lib`/`svg2pdf`), declarative template JSON applied as CRDT transactions |
| **G2** | Smooth panning at 2,000 objects | Performance (8) | `rbush` O(log N) viewport frustum culling, `requestAnimationFrame` dirty-flag rendering, Level-of-Detail (LOD) text greeking, cached wrapped text lines |
| **B1** | Realtime scaled across 2 server instances (Redis Pub/Sub) | Bonus (+30 pool) | Two `services/sync` instances (`sync-1`, `sync-2`) behind Nginx/Caddy connected via binary Redis Pub/Sub channels with echo-loop suppression |
| **B2** | AI "critique my system design" leaving comments | Bonus (+30 pool) | Dedicated BullMQ job reading board topology via CRDT snapshot, generating anchored architectural critiques posted via internal comments API |
| **B3** | Voice to sticky notes | Bonus (+30 pool) | Web Speech API streaming dictation (zero-latency Chrome/Edge) + `MediaRecorder` upload fallback transcribed via Gemini audio API into CRDT sticky notes |
| **Eval** | Exact env-gated REST test hooks sharing the live CRDT | Engineering (10) + Realtime (20) | `ENABLE_EVAL_HOOKS=true` routes on `services/api` proxied through `services/sync` Internal CRDT Gateway |

---

## 2. High-Level Multi-Service Architecture

Mirro is structured as an **all-TypeScript monorepo** (`pnpm` workspaces + Turborepo) deploying four application services behind a single edge reverse proxy, supported by PostgreSQL 16 and Redis 7.

```mermaid
flowchart LR
    subgraph Clients["Browser Clients (10+ Concurrent)"]
        C1["Browser A (Canvas + Yjs + IndexedDB)"]
        C2["Browser B (Canvas + Yjs + IndexedDB)"]
        EVAL["Automated Eval / REST Client"]
    end

    PROXY["Nginx / Caddy Edge Reverse Proxy"]

    subgraph Services["Application Services (Docker Compose)"]
        WEB["apps/web (Next.js App Router)"]
        API["services/api (Fastify REST + SSE)"]
        SYNC1["services/sync-1 (Node WS + Yjs)"]
        SYNC2["services/sync-2 (Node WS + Yjs)"]
        AI["services/ai-worker (BullMQ + Vercel AI SDK)"]
    end

    subgraph Data["Shared State & External"]
        PG[("PostgreSQL 16 (Relational + CRDT BYTEA)")]
        REDIS[("Redis 7 (Pub/Sub + BullMQ + Locks/Cache)")]
        LLM["LLM Provider (Gemini Default / OpenAI / Anthropic / Groq)"]
    end

    C1 -->|"HTTPS / WS"| PROXY
    C2 -->|"HTTPS / WS"| PROXY
    EVAL -->|"REST + Bearer Token"| PROXY

    PROXY -->|"/"| WEB
    PROXY -->|"/api/*"| API
    PROXY -->|"/ws/* (sticky/round-robin)"| SYNC1
    PROXY -->|"/ws/* (sticky/round-robin)"| SYNC2

    API -->|"SQL (Drizzle)"| PG
    API -->|"Enqueue AI Jobs / Subscribe SSE"| REDIS
    API -->|"Internal CRDT Gateway (HTTP)"| SYNC1

    SYNC1 <-->|"Binary Pub/Sub (Updates + Awareness)"| REDIS
    SYNC2 <-->|"Binary Pub/Sub (Updates + Awareness)"| REDIS
    SYNC1 -->|"Snapshots + Updates"| PG
    SYNC2 -->|"Snapshots + Updates"| PG

    AI <-->|"BullMQ Jobs + Progress Events"| REDIS
    AI -->|"Structured Prompt / Audio"| LLM
    AI -->|"Apply CRDT Edit / Post Critique"| SYNC1
    AI -->|"Save Job Status / Comments"| API
```

### Service Boundaries & Responsibilities

| Service / Package | Path | Responsibility | Owns / Touches |
| :--- | :--- | :--- | :--- |
| **Web Client** | `apps/web` | Infinite HTML5 2D Canvas engine, toolbars, comments/history/AI sidebars, voice input, PNG/SVG/PDF export, templates, `y-indexeddb` offline sync, awareness cursors | Browser UI state, local `Y.Doc` replica, IndexedDB |
| **REST & SSE API** | `services/api` | Auth (signup/login/JWT), workspaces, boards, RBAC enforcement, share links, version history metadata, comments, `@mentions`, notifications SSE, AI job submission & progress SSE, env-gated eval hooks | Relational PostgreSQL tables, Redis BullMQ producer, role cache |
| **Realtime Sync Server** | `services/sync` | WebSocket server hosting live `Y.Doc` rooms, enforcing WS-level RBAC, broadcasting Yjs deltas & awareness, Redis Pub/Sub cross-instance relay, debounced persistence, snapshot compaction, Internal CRDT Gateway | `board_snapshots`, `board_updates`, Redis Pub/Sub & compaction locks |
| **Async AI Worker** | `services/ai-worker` | Consumes BullMQ jobs, reads live board state, calls Vercel AI SDK with Zod schemas, computes deterministic graph/cluster layouts, emits progress events, commits CRDT mutations or critique comments | BullMQ worker loops, LLM adapter, layout engines |
| **Shared Kernel** | `packages/shared` | Single source of truth for Zod schemas, TypeScript domain types, Yjs `Y.Doc` schema & mutation helpers, binary WS protocol opcodes, RBAC capability matrix, starter templates | Pure TypeScript library (zero runtime I/O) |

---

## 3. Finalized Technology Stack

| Layer | Selected Technology | Rationale |
| :--- | :--- | :--- |
| **Monorepo & Build** | `pnpm` workspaces + Turborepo + TypeScript (strict) | Single language across client, API, sync, worker, and shared CRDT helpers; eliminates schema drift between REST hooks, AI worker, and browser canvas. |
| **Frontend** | Next.js (App Router), React 19, Tailwind CSS | Fast app shell, clean routing for auth/workspaces/boards/share links, accessible HUD panels alongside the imperative canvas surface. |
| **Canvas Engine** | Custom HTML5 2D Canvas + `rbush` R-tree | Maximum control and lowest overhead at 2,000+ objects; O(log N) viewport culling & hit-testing; crisp HiDPI text/vector rendering; deterministic SVG/PDF serialization; single `<textarea>` DOM overlay for text editing. |
| **CRDT & Offline** | `yjs`, `y-protocols`, `lib0`, `y-indexeddb` | Battle-tested YATA CRDT with compact binary updates, built-in `StateVector` delta sync, per-origin `Y.UndoManager`, and native IndexedDB offline persistence. |
| **API Service** | Fastify, Zod, Drizzle ORM, `pg`, Argon2, JWT, SSE | Low-overhead schema-validated REST API, clean SSE streaming for notifications and AI progress, type-safe SQL migrations and queries. |
| **Sync Service** | Node.js `ws`, `yjs`, `y-protocols`, `ioredis` | Lightweight raw WebSocket framing (binary) without Socket.IO overhead; trivial Redis Pub/Sub byte-buffer relaying for multi-instance scaling. |
| **AI Queue & Worker** | BullMQ + Redis 7, Vercel AI SDK (`ai` + `@ai-sdk/google`), `dagre` / `elkjs` | Reliable retries, backpressure, and job progress pub/sub; provider-agnostic LLM interface defaulting to **Gemini** (swappable to OpenAI, Anthropic, or Groq via env vars); deterministic non-overlapping diagram layouts. |
| **Database** | PostgreSQL 16 | ACID guarantees for workspaces/RBAC/comments and native `BYTEA` storage for compact Yjs binary snapshots and incremental update logs. |
| **Cache / Bus / Queue** | Redis 7 | Serves three roles with minimal operational footprint: Sync Server Pub/Sub, BullMQ job broker/progress stream, and distributed compaction lock + short-TTL RBAC cache. |
| **Edge Proxy & Infra** | Nginx (or Caddy) + Docker Compose | Single-origin routing (`/`, `/api/*`, `/ws/*`), WebSocket upgrade support, and effortless 2-instance `sync` deployment for local dev and production evaluation. |

---

## 4. CRDT Data Model & Conflict Resolution

> **Walkthrough Topic #1:** *"How does your CRDT resolve a conflict?"*

### 4.1 `Y.Doc` Schema

Every board maps 1:1 to a single Yjs `Y.Doc` (`guid = boardId`). The document holds two top-level shared types:

```text
Y.Doc (boardId)
├── objects: Y.Map<Y.Map<unknown>>        // Keyed by UUID v4 object ID
│   └── [objectId]: Y.Map
│       ├── "id": string                  // Immutable UUID
│       ├── "type": "sticky" | "rect" | "ellipse" | "text" | "connector" | "frame"
│       ├── "x": number                   // World coordinate X
│       ├── "y": number                   // World coordinate Y
│       ├── "w": number                   // Width (>= MIN_WIDTH)
│       ├── "h": number                   // Height (>= MIN_HEIGHT)
│       ├── "text": Y.Text                // Character-level CRDT text (never overwritten as a whole string)
│       ├── "color": string               // Fill / sticky hex token
│       ├── "stroke": string              // Border / line color
│       ├── "zIndex": number              // Fractional index or timestamped layer order
│       ├── "fromId": string | null       // Connector source object ID
│       ├── "toId": string | null         // Connector target object ID
│       ├── "fromAnchor": string | null   // "top" | "right" | "bottom" | "left" | "auto"
│       ├── "toAnchor": string | null
│       ├── "parentFrameId": string | null // Frame containment link
│       ├── "rotation": number            // Optional degrees (default 0)
│       ├── "meta": string                // JSON string for extensible metadata (e.g. aiBatchId, theme)
│       ├── "createdBy": string           // User ID
│       └── "updatedAt": number           // Informational wall-clock ms (not used for conflict resolution)
│
└── aiHistory: Y.Array<Y.Map<unknown>>    // Append-only collaborative receipts for universal AI undo
    └── [i]: Y.Map
        ├── "batchId": string             // Unique ID matching tagged AI transaction
        ├── "action": "cluster" | "diagram" | "summary"
        ├── "label": string               // Human-readable title (e.g. "Cluster 12 stickies")
        ├── "actorUserId": string         // User who triggered the AI job
        ├── "createdAt": number
        ├── "undone": boolean             // Shared flag so everyone sees undo status
        └── "inverseOps": string          // Serialized JSON inverse patch (delete created IDs / restore prior fields)
```

### 4.2 Ephemeral Presence (`y-protocols/awareness`)

Cursor positions, names, colors, selections, and active tool indicators are **not** stored in the persisted `Y.Doc`. They flow over `y-protocols/awareness` with automatic disconnect expiry (30s timeout):

```json
{
  "user": { "id": "u_123", "name": "Asha", "color": "#2563eb", "role": "editor" },
  "cursor": { "x": 420.5, "y": 190.0 },
  "selectedIds": ["obj_1", "obj_2"],
  "viewport": { "x": 0, "y": 0, "zoom": 1.0 }
}
```

### 4.3 Conflict Resolution Matrix

Yjs is a **state-based & operation-based CRDT** using the **YATA** algorithm for sequences (`Y.Text`, `Y.Array`) and **Lamport-ordered Last-Write-Wins (LWW) per key** for maps (`Y.Map`). Every replica converges to the exact same bit-identical state regardless of message order or delivery delay.

| Scenario | What Happens Internally | Resulting State |
| :--- | :--- | :--- |
| **Different fields edited simultaneously** (User A moves `x, y`; User B edits `color` on the same sticky note) | Updates touch distinct keys inside the object's inner `Y.Map`. Neither shadows the other. | **Both edits preserved.** Object has User A's new position AND User B's new color. |
| **Same scalar field edited simultaneously** (User A sets `x = 100`; User B sets `x = 300`) | Both write key `"x"` in `Y.Map`. Yjs compares the operation's Lamport clock `(clock, clientID)`. Higher Lamport clock wins; ties break deterministically by higher `clientID`. | **Zero divergence.** Every client settles on the exact same `x` value — never corrupted, never lost silently due to server overwrite. |
| **Same object text edited simultaneously** (User A appends `" — done"`; User B prepends `"URGENT: "`) | Because `text` is a `Y.Text` sequence (not a string scalar), each character insertion has a unique `(clientID, clock)` ID and references its left/right neighbors via YATA. | **Both text edits merge cleanly** at the character level: `"URGENT: ... — done"`. |
| **Two users create objects at once** (even offline) | Each object uses a client-generated UUID v4 as its key in the outer `objects` `Y.Map`. | **No key collisions.** Both objects appear once merged. |
| **User A edits an object while User B deletes it** | In Yjs, deletions create tombstones and remove the key from the `Y.Map`. Delete vs. concurrent nested property edit resolves deterministically via `Y.Map` item ordering (delete takes effect if the key entry itself is deleted after creation, preventing zombie objects). | Consistent across all replicas; connected `connector` objects detect missing `fromId`/`toId` during render and gracefully detach to their last known endpoint rather than crashing. |
| **Offline edits & reconnect** | Client persists every local update into IndexedDB via `y-indexeddb` while disconnected. On reconnect, client sends `SyncStep1` (its compact State Vector `{clientID → maxClock}`). Sync Server replies with `SyncStep2` (only missing updates) and requests the client's missing updates. | Minimal delta bandwidth; full bidirectional merge with zero conflicts or reloads. |

---

## 5. Unified CRDT Pipeline & Automated Eval Test Hooks

The problem statement requires automated test hooks gated by an environment flag (`ENABLE_EVAL_HOOKS=true`). Crucially, **every REST mutation must go through the exact same Yjs CRDT** as canvas edits so browsers see changes live.

### 5.1 Exact Test Hook Contract (`ENABLE_EVAL_HOOKS=true`)

When `ENABLE_EVAL_HOOKS` is `false` or unset, `/api/eval/*` returns `404 Not Found`. When `true`, `services/api` exposes:

1. **`POST /api/eval/session`** (no auth required when eval hooks enabled)
   - Creates a fresh workspace, a fresh board, and 4 seeded users (`owner`, `editor`, `commenter`, `viewer`) bound to that board with signed JWT access tokens.
   - Response (`200` / `201`):
     ```json
     {
       "board_id": "uuid",
       "owner_token": "jwt",
       "editor_token": "jwt",
       "commenter_token": "jwt",
       "viewer_token": "jwt"
     }
     ```
2. **`GET /api/boards/{board_id}/objects`** (`Authorization: Bearer <token>`)
   - Allowed roles: `owner`, `editor`, `commenter`, `viewer`.
   - Reads the materialized object list directly from the live `Y.Doc` in `services/sync`.
   - Response (`200`):
     ```json
     {
       "objects": [
         { "id": "uuid", "type": "sticky", "x": 120, "y": 80, "w": 200, "h": 140, "text": "Hello" }
       ]
     }
     ```
3. **`POST /api/boards/{board_id}/objects`** (`Authorization: Bearer <token>`)
   - Allowed roles: `owner`, `editor` (`commenter` and `viewer` receive `403 Forbidden`).
   - Request body:
     ```json
     { "type": "sticky|rect|ellipse|text|connector|frame", "x": 100, "y": 200, "w": 180, "h": 120, "text": "Note" }
     ```
   - Response (`201`):
     ```json
     { "id": "uuid" }
     ```
4. **`PATCH /api/boards/{board_id}/objects/{id}`** (`Authorization: Bearer <token>`)
   - Allowed roles: `owner`, `editor` (`commenter` and `viewer` receive `403 Forbidden`).
   - Updates specified fields (including `text`, updated via minimal `Y.Text` diff inside a `Y.Doc` transaction) and returns `200` with the updated object (or `404` if missing).

### 5.2 Unified Mutation Sequence (REST Hook → Live CRDT → All Browsers)

`services/api` never writes raw JSON object rows to Postgres. Instead, it authenticates the JWT + RBAC role and forwards the validated command to `services/sync`'s **Internal CRDT Gateway** (protected by `X-Internal-Secret: <INTERNAL_SERVICE_SECRET>` and unreachable from the public edge proxy).

```mermaid
sequenceDiagram
    participant Eval as Automated Test / REST Client
    participant API as services/api (Fastify)
    participant Sync1 as services/sync-1 (CRDT Gateway)
    participant PG as PostgreSQL 16
    participant Redis as Redis 7 (Pub/Sub)
    participant Sync2 as services/sync-2
    participant Browser as Connected Browser B

    Eval->>API: POST /api/boards/{id}/objects (Bearer editor_token)
    API->>API: Validate JWT, board membership & role (owner|editor)
    API->>Sync1: POST /internal/boards/{id}/objects (X-Internal-Secret)
    Sync1->>Sync1: Ensure Y.Doc loaded (snapshot + tail updates)
    Sync1->>Sync1: Execute Y.Doc.transact() -> insert Y.Map + Y.Text
    Sync1->>Sync1: Capture binary delta via doc.on('update')
    par Persist & Fan Out
        Sync1->>PG: INSERT INTO board_updates (board_id, update_blob)
    and
        Sync1->>Sync1: Broadcast WS MSG_SYNC_UPDATE to local clients
    and
        Sync1->>Redis: PUBLISH board:{id}:updates (instanceId + delta)
    end
    Redis-->>Sync2: Deliver binary delta
    Sync2->>Sync2: Ignore if same instanceId; else Y.applyUpdate(doc, delta)
    Sync2->>Browser: Broadcast WS MSG_SYNC_UPDATE
    Browser->>Browser: Apply delta -> update rbush -> repaint Canvas
    Sync1-->>API: 201 { id }
    API-->>Eval: 201 { id }
```

This single pipeline guarantees **100% consistency** across:
- Browser WebSocket edits
- Automated eval REST hooks
- AI Facilitator edits
- Version History Restore
- Offline reconnect merges

---

## 6. Persistence, Snapshot Compaction & Version History

> **Walkthrough Topic #2:** *"How are snapshots and updates stored?"*

### 6.1 Relational & CRDT Database Schema (PostgreSQL 16)

- **Identity & Access:**
  - `users (id, email, name, password_hash, avatar_color, created_at)`
  - `workspaces (id, name, slug, owner_id, created_at)`
  - `workspace_members (workspace_id, user_id, role, joined_at)`
  - `boards (id, workspace_id, title, created_by, current_version, is_eval, created_at, updated_at)`
  - `board_members (board_id, user_id, role, created_at)` — `role` ∈ `owner | editor | commenter | viewer`
  - `share_links (id, board_id, token_hash, role, expires_at, revoked_at, created_by)`
- **CRDT Persistence & Version History:**
  - `board_snapshots (id, board_id, seq, state_blob BYTEA, state_vector BYTEA, object_count INT, reason TEXT, label TEXT, created_by UUID NULL, created_at)`
    - `reason` ∈ `'compaction' | 'checkpoint' | 'manual' | 'pre_restore'`
    - Indexed on `(board_id, seq DESC)` for instant latest-snapshot lookup.
  - `board_updates (id BIGSERIAL PRIMARY KEY, board_id UUID, update_blob BYTEA, origin TEXT, created_at)`
    - Indexed on `(board_id, id ASC)` for sequential replay after the latest snapshot's `seq`.
- **Collaboration & AI:**
  - `comments (id, board_id, object_id, parent_comment_id NULL, author_id, body, resolved_at NULL, created_at, updated_at)`
  - `notifications (id, user_id, board_id, comment_id NULL, type, payload_json, read_at NULL, created_at)`
  - `ai_jobs (id, board_id, requested_by, kind, status, progress_pct, status_message, input_json, result_json, error_text, created_at, completed_at)`

### 6.2 Incremental Flush & Distributed Snapshot Compaction

1. **Hot Path (Live Editing):**
   - Incoming Yjs binary deltas are applied immediately in memory and relayed over WebSocket + Redis Pub/Sub within milliseconds.
   - To avoid saturating Postgres during rapid mouse drags (60 updates/sec), `services/sync` buffers updates per board and merges them with `Y.mergeUpdates(buffer)` before flushing **every 200ms OR 25 updates** — whichever comes first.
   - **Immediate Flush Guarantees:** REST gateway mutations, AI Facilitator edits, manual checkpoint saves, and last-client disconnect (room drain) flush synchronously before returning/evicting.
2. **Compaction Strategy (Preventing Unbounded Replay):**
   - After a flush, if `tailUpdateCount >= 50` OR `tailBytes >= 256 KB` (configurable via env), `services/sync` attempts to acquire a short-lived Redis lock: `SET lock:compact:{boardId} {instanceId} NX PX 15000`.
   - The winning instance runs inside a Postgres transaction:
     1. Reads the latest `board_snapshots` row (`seq = S0`) and all `board_updates` with `id > S0` up to `maxId = S1`.
     2. Merges them using `Y.mergeUpdates([snapshot.state_blob, ...updates])` (and encodes the `state_vector`).
     3. Inserts a new `board_snapshots` row with `seq = S1`, `reason = 'compaction'`.
     4. Deletes compacted rows from `board_updates` where `board_id = X AND id <= S1`.
     5. Retains `manual`, `checkpoint`, and `pre_restore` snapshots indefinitely (plus a rolling window of recent periodic checkpoints) to power the Version History timeline.
   - No client is blocked during compaction because `Y.mergeUpdates` operates cleanly on immutable historical byte buffers.

### 6.3 2,000-Object Board Load Budget (Target: < 2,000ms)

| Phase | Operation | Estimated Time |
| :--- | :--- | :--- |
| 1. Auth + Metadata | `GET /api/boards/:id` (indexed PK + Redis role cache) | ~15–30 ms |
| 2. WS Connect & Room Load | Single `SELECT` on latest `board_snapshots` + tail `board_updates` (~150–350 KB binary for 2,000 objects) | ~40–90 ms |
| 3. Binary Transfer | Single Yjs `SyncStep2` compressed binary WebSocket frame | ~30–120 ms |
| 4. Client CRDT Hydration | `Y.applyUpdate(localDoc, blob)` into in-memory maps | ~40–80 ms |
| 5. Spatial Index Bulk Load | `rbush.load(items)` (STR bulk packing, faster than 2,000 individual inserts) | ~5–15 ms |
| 6. First Canvas Paint | Viewport cull + draw only visible objects (~50–150 items on screen) | ~10–25 ms |
| **Total End-to-End** | **Cold board open → interactive 2,000-object canvas** | **~140–360 ms** (well under the 2s budget) |

### 6.4 CRDT-Safe Version History Restore

Overwriting the database with an old snapshot would break live and offline clients whose Lamport clocks are already ahead of that snapshot. Instead, Restore is a **forward CRDT diff transaction**:

1. User clicks **Restore** on snapshot `V` in the Version History panel (requires `owner` or `editor`).
2. `services/sync` captures the current live `Y.Doc` as a `pre_restore` snapshot (so the restore itself is always reversible).
3. Loads snapshot `V` into a temporary offline `Y.Doc` (`targetDoc`).
4. Inside a single `liveDoc.transact(..., VERSION_RESTORE_ORIGIN)`:
   - Deletes any `objectId` present in `liveDoc` but absent in `targetDoc`.
   - Inserts any `objectId` present in `targetDoc` but absent in `liveDoc`.
   - For shared objects, updates differing scalar keys and applies minimal `Y.Text` diff.
5. Emits a single forward binary delta persisted to `board_updates` and broadcast to all online clients (and cleanly merged by any offline client upon reconnect).

---

## 7. Horizontal Realtime Scaling via Redis Pub/Sub (Bonus)

To run 2+ stateless `services/sync` instances (`sync-1`, `sync-2`) behind Nginx/Caddy without sticky-session fragility:

- Each `services/sync` instance generates a random `instanceId` (UUID) at startup.
- For every active room `boardId`, the instance subscribes to two Redis binary channels:
  - `board:{boardId}:updates` — durable Yjs document deltas
  - `board:{boardId}:awareness` — ephemeral cursor/selection frames
- **Binary Envelope Format:** `[16-byte instanceId][1-byte messageType][N-byte Yjs payload]`.
- On receive, the instance compares the first 16 bytes with its own `instanceId`. Matching frames are dropped (preventing echo loops). Non-matching frames are applied to the local `Y.Doc` (with `REDIS_RELAY_ORIGIN` so it is **not** re-published or double-persisted to Postgres) and fanned out to local WebSocket clients.
- On room drain (zero local WS clients remaining and idle grace period of 30s elapsed), the instance flushes pending updates, unsubscribes from Redis, and destroys the in-memory `Y.Doc`.

```mermaid
sequenceDiagram
    participant BA as Browser A
    participant S1 as services/sync-1
    participant R as Redis 7 (Pub/Sub)
    participant S2 as services/sync-2
    participant BB as Browser B

    BA->>S1: WS MSG_SYNC_UPDATE (delta)
    S1->>S1: Verify WS role in (owner, editor)
    S1->>S1: Y.applyUpdate(doc1, delta, CLIENT_ORIGIN)
    S1->>S1: Broadcast to other clients on S1
    S1->>R: PUBLISH board:{id}:updates [S1_id + type + delta]
    R-->>S2: Binary message delivered
    S2->>S2: S1_id != S2_id (accept)
    S2->>S2: Y.applyUpdate(doc2, delta, REDIS_RELAY_ORIGIN)
    S2->>BB: WS MSG_SYNC_UPDATE (delta)
    BB->>BB: Apply delta + repaint Canvas
```

---

## 8. Custom HTML5 2D Canvas Engine & 2,000-Object Performance

### 8.1 Architecture & Rendering Pipeline

The canvas surface avoids DOM nodes per object. One `<canvas>` element renders the entire infinite world at native `window.devicePixelRatio`:

1. **Incremental Scene Graph:** `Map<string, RenderObject>` mirrors `Y.Doc`'s `objects` map via `observeDeep`. Only mutated objects re-measure their text wrap cache and update their bounding box in `rbush`.
2. **Spatial Indexing (`rbush` R-tree):** Every object's world-space AABB `{minX, minY, maxX, maxY, id}` is stored in `rbush`.
   - **Viewport Frustum Culling:** On each render frame, `tree.search(viewportBounds)` returns only visible objects in O(log N + K).
   - **Pointer Hit-Testing:** Hover, click, and connector snap targets query a tiny bounding box around the cursor instead of scanning 2,000 objects.
3. **Dirty-Flag `requestAnimationFrame` Loop:** Camera pans, zoom events, Yjs updates, and cursor moves set `dirty = true`. When idle, zero GPU/CPU canvas draws occur.
4. **Level-of-Detail (LOD) Rendering:**
   - `zoom >= 0.45`: Full crisp shadows, wrapped text, connector arrowheads, resize handles.
   - `0.15 <= zoom < 0.45`: Simplified borders, cached text-line bars ("greeking") instead of slow `fillText` calls.
   - `zoom < 0.15`: Flat colored rectangles/circles with crisp outlines for silky 60 FPS bird's-eye panning across 2,000+ objects.
5. **World/Screen Transform & Grid:** Infinite dot/line grid rendered analytically in screen space modulo scaled grid step — zero allocations.

### 8.2 Interactive Editing Tools (M2)

- **Primitives:** Sticky notes, rectangles, ellipses, standalone text, orthogonal/curved connectors (anchored to object edges and auto-rerouting as endpoints move), and named Frames (dragging a frame translates contained child objects linked by `parentFrameId`).
- **Manipulation:** Single select, shift-click multi-select, marquee box selection, drag-to-move (batched inside a single `Y.Doc.transact` per pointer frame), 8-handle resize with aspect/minimum clamping.
- **Inline Text Editing:** Double-clicking an object mounts **one** floating `<textarea>` overlay aligned precisely to the object's transformed screen coordinates. Keystrokes diff directly into the object's `Y.Text` so remote collaborators see live typing character-by-character without stealing selection focus.
- **Live Cursors:** Drawn on a lightweight overlay pass (same `rAF` or second transparent `<canvas>` layer) so remote cursor chatter never invalidates cached static board layers.

### 8.3 Exports & Templates (G1)

- **PNG Export:** Renders the tight bounding box of all (or selected) objects onto an offscreen canvas at `2x`/`3x` resolution, calling `toBlob('image/png')`.
- **SVG Export:** Deterministic pure-TypeScript serializer mapping each `RenderObject` (`sticky`, `rect`, `ellipse`, `text`, `connector`, `frame`) to clean `<rect>`, `<ellipse>`, `<path>`, `<text>` XML elements.
- **PDF Export:** Embeds the generated SVG/vector layout into a page-fitted PDF using `pdf-lib` / `svg2pdf.js`.
- **Starter Templates:** Declarative JSON graphs in `packages/shared/templates`:
  - *Sprint Retrospective* (Start / Stop / Continue / Action Items frames + example stickies)
  - *User Journey Map* (Stages × Actions / Thoughts / Pain Points / Opportunities grid)
  - Inserted into the live `Y.Doc` inside a single undoable transaction.

---

## 9. Auth, Workspaces, Server-Side RBAC & Comments

### 9.1 Authentication & Token Strategy (M1)

- Email/password accounts hashed with **Argon2id**.
- Short-lived JWT access tokens (`Authorization: Bearer <token>`) signed with `JWT_SECRET` (containing `sub`, `name`, `email`, optional `evalBoardId`).
- **Share Links:** Cryptographically random tokens hashed with SHA-256 in `share_links` with scoped role (`viewer`, `commenter`, or `editor`), optional expiration, and instant revocation. Opening a share link authenticates or mints a scoped guest session JWT enforced identically on the server.

### 9.2 Server-Side RBAC Capability Matrix

Enforced at **both** `services/api` (Fastify `preHandler` hook) and `services/sync` (WebSocket upgrade auth + binary frame gate).

| Capability | `owner` | `editor` | `commenter` | `viewer` |
| :--- | :---: | :---: | :---: | :---: |
| View board, pan/zoom, read objects & comments | Yes | Yes | Yes | Yes |
| Broadcast ephemeral cursor / presence | Yes | Yes | Yes | Yes |
| Create, move, resize, edit, delete objects (WS & REST) | Yes | Yes | **403 / Dropped** | **403 / Dropped** |
| Trigger AI Facilitator (cluster / diagram / summary) | Yes | Yes | **403** | **403** |
| Create & reply to comments, `@mention` | Yes | Yes | Yes | **403** |
| Trigger AI System Design Critique (comments) | Yes | Yes | Yes | **403** |
| Create/restore Version History snapshots | Yes | Yes | **403** | **403** |
| Manage board members, roles, share links, delete board | Yes | **403** | **403** | **403** |

> **WebSocket Write Enforcement:** When `services/sync` receives a `MSG_SYNC_UPDATE` binary frame from a connection whose verified role is `viewer` or `commenter`, the server immediately drops the frame, does **not** apply or relay it, and sends a structured `MSG_ERROR (FORBIDDEN_READ_ONLY)` frame back to the socket.

### 9.3 Comments, `@Mentions` & Notifications (M5)

- Comment threads are anchored to an `objectId` (with optional `parent_comment_id` for replies) and persisted in PostgreSQL.
- On creation, `services/api` parses `@mentions` against board/workspace members, inserts rows into `notifications`, and publishes to Redis channel `user:{userId}:notifications`.
- `apps/web` maintains an authenticated SSE connection (`/api/notifications/stream`) for instant toast alerts, unread badge counts, and click-to-zoom focus directly onto the commented canvas object.
- The canvas displays a lightweight pin badge count on objects with unresolved comment threads (synced via a lightweight SSE event `comment.updated`).

---

## 10. Async AI Facilitator & Universal Undoability

> **Walkthrough Topic #3:** *"How does the AI edit stay undoable for everyone?"*

### 10.1 Async Job Pipeline (BullMQ + SSE Progress)

1. Client calls `POST /api/boards/:boardId/ai/{cluster|diagram|summary|critique}`.
2. `services/api` verifies RBAC, inserts an `ai_jobs` row (`status = 'queued'`), enqueues a BullMQ job on queue `ai-facilitator`, and immediately returns `202 { jobId }`.
3. Client subscribes to `GET /api/boards/:boardId/ai/jobs/:jobId/stream` (SSE).
4. `services/ai-worker` executes stages, publishing progress events over Redis to the SSE stream:
   - `10%` — `reading_board` (fetches live objects from `services/sync` internal snapshot endpoint)
   - `35%` — `generating` (calls provider-agnostic Vercel AI SDK with Zod structured output)
   - `70%` — `computing_layout` (computes deterministic collision-free coordinates)
   - `90%` — `applying_crdt` (commits atomic batch through `services/sync` Internal CRDT Gateway)
   - `100%` — `completed` (returns summary / created IDs / `aiBatchId`)

### 10.2 Provider-Agnostic LLM Adapter

`services/ai-worker` wraps the **Vercel AI SDK** (`generateObject` with Zod schemas) behind a single factory driven by env variables:

```text
AI_PROVIDER=gemini          # gemini | openai | anthropic | groq
AI_MODEL=gemini-2.5-flash   # overridable per provider
GOOGLE_GENERATIVE_AI_API_KEY=...
```

Swapping providers requires zero application code changes — only environment variables.

### 10.3 AI Workflows (Mandatory M6 + Bonus B2 & B3)

| Feature | Input | AI Output (Zod Schema) | Layout & Canvas Result |
| :--- | :--- | :--- | :--- |
| **(a) Cluster Stickies** | Selected sticky note IDs + text | Array of `{ themeLabel, color, noteIds[] }` | Creates labelled `frame` objects arranged horizontally; moves each sticky note into a clean non-overlapping grid inside its theme frame; updates `parentFrameId`. |
| **(b) Text to Diagram** | Natural language prompt (e.g. *"draw the architecture of a URL shortener"*) | Typed graph `{ nodes: [{ id, type, label, tier? }], edges: [{ from, to, label? }] }` | `dagre` / `elkjs` computes top-to-bottom or left-to-right layered positions with guaranteed spacing; emits editable shapes (`rect`, `ellipse`, `text`) + anchored `connector` objects inside a new titled frame, placed clear of existing board content. |
| **(c) Board Summary** | Full board objects (stickies, shapes, frames, text) | `{ executiveSummary, keyThemes[], decisions[], actionItems: [{ owner?, task, priority }] }` | Inserts a formatted Summary `frame` containing structured sticky/text items on the right edge of the board AND stores the rich markdown report in `ai_jobs.result_json` for the AI side panel. |
| **(Bonus B2) Critique System Design** | Board diagram topology + connectors | Array of `{ targetObjectId, severity: 'high'|'medium'|'low', category, critique, suggestion }` | Posts anchored threaded comments directly via `services/api` internal comments endpoint (attributed to the **Mirro AI** system user), highlighting bottlenecks, SPOFs, missing caches, or security gaps. |
| **(Bonus B3) Voice to Sticky Notes** | Live microphone audio | Transcript split into distinct concise ideas | **Primary:** Web Speech API for zero-latency streaming dictation in supported browsers; **Fallback:** `MediaRecorder` blob → `POST /api/boards/:id/voice` → Gemini multimodal transcription → segmented sticky notes placed in a tidy row via the CRDT pipeline. |

### 10.4 Universal AI Undoability (Undoable by Everyone)

A naive AI integration creates objects directly from the worker, which breaks `Ctrl+Z` for human clients because `Y.UndoManager` only tracks transactions matching a local origin. Mirro solves this with a **two-layer universal undo architecture**:

1. **Layer 1 — Live Atomic `Y.UndoManager` Integration (All Active Editors):**
   - Each browser client initializes its `Y.UndoManager` to track **both** `LOCAL_USER_ORIGIN` (the user's own edits) and `AI_FACILITATOR_ORIGIN` (collaborative AI edits).
   - When `services/sync` applies an AI batch transaction from `services/ai-worker`, it broadcasts the resulting binary delta wrapped in a special WebSocket opcode **`MSG_SYNC_AI_EDIT`** (carrying `batchId` + `delta`) instead of plain `MSG_SYNC_UPDATE`.
   - Every connected editor brackets application of that delta with `undoManager.stopCapturing()` and applies it with origin `AI_FACILITATOR_ORIGIN`.
   - **Result:** The AI action lands as **one atomic undo step** on every active editor's undo stack. Pressing `Ctrl+Z` (or clicking Undo) immediately removes the entire generated diagram or restores every clustered sticky note to its original position — and syncs that undo live to every other collaborator!
2. **Layer 2 — Persistent `aiHistory` Collaborative Receipt (Late Joiners & Page Refreshes):**
   - Inside the *exact same* `Y.Doc.transact()` as the AI edit, `services/sync` appends an entry to `aiHistory` containing `batchId`, `label`, `undone: false`, and a compact `inverseOps` JSON payload (the IDs of created objects to delete, and the exact prior `{x, y, w, h, color, parentFrameId}` snapshots of moved objects to restore).
   - Any editor — **even someone who joined after the AI ran or refreshed the browser** — sees the AI action in the **AI Activity / Undo** list and can click **Undo AI Action**.
   - Clicking it sends a forward CRDT transaction applying `inverseOps` and flipping `undone = true`, ensuring clean convergence even in the presence of offline editors.

> **Why human edits stay independent:** Normal edits from User B arrive as `MSG_SYNC_UPDATE` with `REMOTE_USER_ORIGIN`, which `Y.UndoManager` does **not** track. User A's `Ctrl+Z` undoes only User A's edits and AI actions — never User B's manual work.

---

## 11. Planned Monorepo Directory Structure

> *Note: This structure is the blueprint for upcoming implementation phases. Only `ARCHITECTURE.md` and `README.md` exist in the repository today.*

```text
mirro/
├── ARCHITECTURE.md
├── README.md
├── package.json                # pnpm workspace root + Turborepo scripts
├── pnpm-workspace.yaml
├── turbo.json
├── docker-compose.yml          # web, api, sync-1, sync-2, ai-worker, postgres, redis, proxy
├── infra/
│   └── nginx/
│       └── nginx.conf          # Routes /, /api/*, /ws/* (round-robin across sync-1 & sync-2)
├── packages/
│   └── shared/                 # Zod schemas, Y.Doc schema, WS binary opcodes, RBAC, templates
│       └── src/
├── apps/
│   └── web/                    # Next.js App Router + custom Canvas 2D engine + rbush
│       └── src/
│           ├── app/            # Auth, workspaces, board view, share link routes
│           ├── canvas/         # Renderer, spatial index, hit-test, tools, LOD, exporters
│           ├── collab/         # Yjs provider, y-indexeddb, awareness, UndoManager
│           └── components/     # Toolbar, comments, history, AI facilitator, voice controls
└── services/
    ├── api/                    # Fastify REST, RBAC, comments, SSE, eval hooks
    │   └── src/
    │       ├── db/             # Drizzle schema & migrations
    │       └── routes/         # auth, workspaces, boards, comments, history, ai, eval
    ├── sync/                   # Node.js ws + Yjs room manager + Redis Pub/Sub + compaction
    │   └── src/
    │       ├── rooms/          # Y.Doc lifecycle, persistence flush, compaction lock
    │       ├── pubsub/         # Binary Redis relay with instanceId echo filter
    │       └── gateway/        # Internal CRDT HTTP API for api & ai-worker
    └── ai-worker/              # BullMQ consumer, Vercel AI SDK adapter, dagre/elkjs layout
        └── src/
            ├── providers/      # Provider-agnostic LLM factory (Gemini default)
            ├── workflows/      # cluster, diagram, summary, critique, voice
            └── layout/         # Grid clustering & DAG diagram layout helpers
```

---

## 12. Testing & Verification Strategy

| Layer | Tooling | What It Verifies |
| :--- | :--- | :--- |
| **Unit Tests** | Vitest | Shared Zod schemas, RBAC matrix, `rbush` hit-testing, SVG export serializer, `Y.Text` minimal diff helper, `inverseOps` AI undo generator |
| **CRDT Convergence & Fuzz** | Vitest + `yjs` | Randomized concurrent inserts, scalar updates, `Y.Text` edits, deletes, and offline partitions across simulated replicas assert byte-identical convergence |
| **API & Eval Contract** | Vitest + Fastify `inject` | `ENABLE_EVAL_HOOKS=true/false` gating, exact JSON contract of `/api/eval/session` and `/api/boards/{id}/objects`, strict `403` enforcement for `viewer`/`commenter` writes |
| **AI Worker Tests** | Vitest (mocked LLM provider) | Deterministic layout (zero node overlap), valid `connector` endpoints, `MSG_SYNC_AI_EDIT` framing, persistent `aiHistory` inverse revert |
| **Multi-Browser Concurrency** | Playwright (6–10 contexts) | Simulates 6+ simultaneous browsers editing shapes/stickies/text + concurrent REST hook writes; asserts zero lost edits, live cursor visibility, and offline disconnect → edit → reconnect merge |
| **Horizontal Scaling Test** | Docker Compose (`sync-1` + `sync-2`) | Connects Browser A to `sync-1` and Browser B to `sync-2`; verifies live sync via Redis Pub/Sub and cross-instance persistence |
| **Performance Benchmark** | Seed script + Playwright trace | Seeds 2,000 objects, cold-loads board asserting time-to-interactive **< 2,000 ms**, measures pan/zoom frame budget targeting smooth ~60 FPS |

---

## 13. Deployment & Environment Architecture

Docker Compose orchestrates the full stack locally or on any single VM/cloud container host:

- `proxy` (Nginx/Caddy) — Public entrypoint (`:80` / `:443`)
- `web` (`apps/web`) — Internal `:3000`
- `api` (`services/api`) — Internal `:4000`
- `sync-1` (`services/sync`) — Internal `:4001` (also hosts internal CRDT gateway)
- `sync-2` (`services/sync`) — Internal `:4002` (Redis Pub/Sub peer)
- `ai-worker` (`services/ai-worker`) — Headless BullMQ consumer
- `postgres` (PostgreSQL 16) — Persistent volume
- `redis` (Redis 7) — Persistent AOF volume

### Key Environment Variables (Planned)

| Variable | Service(s) | Purpose |
| :--- | :--- | :--- |
| `DATABASE_URL` | `api`, `sync` | PostgreSQL connection string |
| `REDIS_URL` | `api`, `sync`, `ai-worker` | Redis connection string for Pub/Sub, BullMQ & locks |
| `JWT_SECRET` | `api`, `sync` | Shared signing key for access & share tokens |
| `INTERNAL_SERVICE_SECRET` | `api`, `sync`, `ai-worker` | Shared secret authenticating internal CRDT & comments calls |
| `ENABLE_EVAL_HOOKS` | `api` | Set to `true` to expose `/api/eval/session` and eval object hooks |
| `AI_PROVIDER` | `ai-worker`, `api` | `gemini` (default) \| `openai` \| `anthropic` \| `groq` |
| `AI_MODEL` | `ai-worker`, `api` | Model ID (default: `gemini-2.5-flash`) |
| `GOOGLE_GENERATIVE_AI_API_KEY` | `ai-worker`, `api` | API key for Gemini (plus optional `OPENAI_API_KEY`, etc.) |
| `COMPACT_MAX_UPDATES` | `sync` | Threshold update count triggering compaction (default `50`) |
| `COMPACT_MAX_BYTES` | `sync` | Threshold tail size triggering compaction (default `262144`) |

---

## 14. Phased Implementation Roadmap

1. **Phase 1 — Foundation & Shared Schema:** Monorepo setup (`pnpm` + Turborepo), Docker Compose (Postgres, Redis), `packages/shared` (Zod schemas, `Y.Doc` schema, WS opcodes, RBAC matrix), Drizzle migrations.
2. **Phase 2 — API, Auth & Eval Hooks:** `services/api` auth/workspaces/boards/share links/RBAC, internal CRDT gateway client, env-gated eval hooks.
3. **Phase 3 — Realtime Sync & Persistence:** `services/sync` WebSocket server, WS RBAC gate, Redis Pub/Sub cross-instance relay (`sync-1` + `sync-2`), `board_snapshots`/`board_updates` persistence, distributed compaction, Version History restore.
4. **Phase 4 — Canvas 2D Engine & Collab UI:** `apps/web` HTML5 2D Canvas + `rbush`, LOD rendering, all primitives/connectors/frames, inline text editing, `y-indexeddb` offline sync, awareness cursors, per-user `Y.UndoManager`.
5. **Phase 5 — Comments, Mentions & Notifications:** Threaded object comments, `@mention` parser, SSE notification stream, canvas comment pin badges.
6. **Phase 6 — AI Facilitator & Universal Undo:** `services/ai-worker`, BullMQ + SSE progress, Gemini/provider-agnostic adapter, Cluster Stickies, Text-to-Diagram, Board Summary, Critique Comments (B2), Voice-to-Stickies (B3), two-layer universal AI undo (`MSG_SYNC_AI_EDIT` + `aiHistory`).
7. **Phase 7 — Exports, Templates, Benchmarks & Polish:** PNG/SVG/PDF export, Retro & User Journey templates, Playwright multi-browser & 2,000-object load benchmark, deployment hardening & final docs.
