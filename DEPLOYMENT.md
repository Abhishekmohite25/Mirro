# Mirro — Scalable Cloud Deployment Guide

This guide deploys Mirro using a **free / low-cost hybrid architecture** designed for real horizontal scaling:

| Layer | Platform | Role | Free / Starter Tier |
| :--- | :--- | :--- | :--- |
| **Web Client** | **Vercel** | `apps/web` (Next.js 15) + global CDN + `/api/*` proxy rewrite | Hobby (Free) |
| **REST & SSE API** | **Fly.io** (`mirro-api`) | `services/api` (Fastify + SSE + auto DB migrations) | `shared-cpu-1x` / 256MB |
| **Realtime Sync Cluster** | **Fly.io** (`mirro-sync`) | **2x** `services/sync` instances (Yjs WebSockets + Redis Pub/Sub) | 2x `shared-cpu-1x` / 256MB |
| **AI Worker** | **Fly.io** (`mirro-ai-worker`) | Headless BullMQ consumer + Gemini/LLM adapter | `shared-cpu-1x` / 256MB |
| **PostgreSQL 16** | **Supabase** or **Neon** | Relational schema + `BYTEA` CRDT snapshots/updates | Free tier (500MB) |
| **Redis 7 (TCP)** | **Redis Cloud** | Binary Pub/Sub, BullMQ queue, distributed compaction locks | Free tier (30MB) |

> **Security note:** Fly.io services communicate privately over WireGuard (`http://mirro-sync.internal:4001`, `http://mirro-api.internal:4000`). Any `/internal/*` request arriving from Fly's public proxy (`fly-client-ip` header) is automatically rejected with `403 Forbidden`.

---

## 1. Provision PostgreSQL 16 (Supabase or Neon)

1. Create a free project on **[Neon](https://neon.tech)** or **[Supabase](https://supabase.com)**.
2. Copy the **direct / pooled PostgreSQL connection string** ending with `?sslmode=require`:
   ```text
   postgres://user:password@ep-xxxx.region.aws.neon.tech/neondb?sslmode=require
   ```
3. You do **not** need to run SQL manually — `mirro-api` automatically applies the idempotent schema (`INIT_SCHEMA_SQL`) on startup (`AUTO_MIGRATE=true`). SSL is enabled automatically for `sslmode=require`, `supabase.co`, `pooler.supabase.com`, and `neon.tech`.
4. To run migrations manually anytime:
   ```bash
   DATABASE_URL="postgres://..." pnpm db:migrate
   ```

---

## 2. Provision Redis 7 TCP (Redis Cloud)

1. Create a free 30MB database on **[Redis Cloud](https://redis.com/try-free/)** (choose the region closest to your Fly.io region, e.g., `ap-southeast-1` for `sin`).
2. Copy the TCP endpoint URL (`redis://` or `rediss://`):
   ```text
   redis://default:PASSWORD@redis-12345.c123.ap-southeast-1-1.ec2.redns.redis-cloud.com:12345
   ```
   *(Mirro automatically enables TLS when the URL starts with `rediss://` and passes ACL username/password to both `ioredis` and BullMQ.)*
3. **Important for BullMQ:** Set the database eviction policy to **`noeviction`** in the Redis Cloud console so queued AI jobs are never dropped.

---

## 3. Deploy Backend Cluster on Fly.io

Install `flyctl` and sign in:
```bash
# Windows PowerShell
pwsh -c "iwr https://fly.io/install.ps1 -useb | iex"
# macOS / Linux
curl -L https://fly.io/install.sh | sh

fly auth login
```

Generate two strong secrets:
```bash
JWT_SECRET=$(openssl rand -hex 32)
INTERNAL_SERVICE_SECRET=$(openssl rand -hex 32)
```

Create the 3 Fly apps (from the **repository root**):
```bash
fly apps create mirro-sync
fly apps create mirro-api
fly apps create mirro-ai-worker
```

*(Note: Fly app names are globally unique. If a name is taken, update `app = "..."` and `.internal` URLs in `infra/fly/fly.*.toml` to match.)*

### 3.1 Set Secrets

Replace the placeholder values with your real DB, Redis, and Vercel domain:

```bash
# Sync cluster secrets
fly secrets set -a mirro-sync \
  DATABASE_URL="postgres://...?sslmode=require" \
  REDIS_URL="redis://default:..." \
  JWT_SECRET="$JWT_SECRET" \
  INTERNAL_SERVICE_SECRET="$INTERNAL_SERVICE_SECRET"

# API service secrets (update CORS_ORIGIN after Vercel deploy!)
fly secrets set -a mirro-api \
  DATABASE_URL="postgres://...?sslmode=require" \
  REDIS_URL="redis://default:..." \
  JWT_SECRET="$JWT_SECRET" \
  INTERNAL_SERVICE_SECRET="$INTERNAL_SERVICE_SECRET" \
  CORS_ORIGIN="https://your-mirro.vercel.app,*.vercel.app" \
  GOOGLE_GENERATIVE_AI_API_KEY="optional-gemini-key"

# AI Worker secrets
fly secrets set -a mirro-ai-worker \
  REDIS_URL="redis://default:..." \
  INTERNAL_SERVICE_SECRET="$INTERNAL_SERVICE_SECRET" \
  GOOGLE_GENERATIVE_AI_API_KEY="optional-gemini-key"
```

*(If `GOOGLE_GENERATIVE_AI_API_KEY` is omitted, the AI Facilitator automatically runs its deterministic fallback so all workflows still work live.)*

### 3.2 Deploy All 3 Services (from Repo Root)

```bash
# 1. Deploy 2x sync servers first (auto-starts 2 machines via min_machines_running = 2)
fly deploy -c infra/fly/fly.sync.toml
fly scale count 2 -c infra/fly/fly.sync.toml

# 2. Deploy API (auto-runs Postgres schema migrations on boot)
fly deploy -c infra/fly/fly.api.toml

# 3. Deploy headless BullMQ AI worker
fly deploy -c infra/fly/fly.ai-worker.toml
```

---

## 4. Deploy Frontend on Vercel

1. Push this repository to GitHub (remember: keep the repo **public** if required for automated grading).
2. Go to **[Vercel](https://vercel.com/new)** and import the repository.
3. Configure project settings:
   - **Root Directory:** `apps/web`
   - **Framework Preset:** Next.js (`apps/web/vercel.json` is auto-detected)
4. Add Environment Variables in Vercel:
   | Variable | Value |
   | :--- | :--- |
   | `NEXT_PUBLIC_API_URL` | `https://mirro-api.fly.dev` |
   | `NEXT_PUBLIC_WS_URL` | `wss://mirro-sync.fly.dev` |
   | `API_PROXY_TARGET` | `https://mirro-api.fly.dev` *(enables `/api/*` rewrite on the Vercel domain for unified eval hook URLs!)* |
5. Click **Deploy**.
6. Once live, tighten `CORS_ORIGIN` on `mirro-api` to your exact Vercel domain:
   ```bash
   fly secrets set -a mirro-api CORS_ORIGIN="https://your-exact-app.vercel.app"
   ```

---

## 5. Verify Production & Scale Horizontally

### Health & Readiness Checks
```bash
curl https://mirro-api.fly.dev/api/health
curl https://mirro-api.fly.dev/api/ready        # verifies PostgreSQL connectivity
curl https://mirro-sync.fly.dev/health
curl https://mirro-sync.fly.dev/ready           # verifies Postgres + Redis Pub/Sub
```

### Eval Hook Smoke Test
```bash
curl -X POST https://your-app.vercel.app/api/eval/session
# Returns: {"board_id", "owner_token", "editor_token", "commenter_token", "viewer_token"}
```

### Verify `/internal/*` Is Blocked Publicly
```bash
curl -i https://mirro-sync.fly.dev/internal/boards/test/objects
# Returns: HTTP 403 Forbidden
```

### Scale Up Anytime (Zero Code Changes)
```bash
# Scale realtime sync nodes horizontally (all sync via Redis Pub/Sub)
fly scale count 4 -c infra/fly/fly.sync.toml

# Scale REST/SSE API instances
fly scale count 2 -c infra/fly/fly.api.toml

# Scale AI worker concurrency
fly scale count 2 -c infra/fly/fly.ai-worker.toml
```

### Optional: Custom Domain + Auto-TLS
- **Vercel:** Project Settings → Domains → add `mirro.yourdomain.com` (CNAME to `cname.vercel-dns.com`).
- **Fly.io:** `fly certs add api.yourdomain.com -a mirro-api` and `fly certs add ws.yourdomain.com -a mirro-sync`, then update `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL`, and `API_PROXY_TARGET`.
