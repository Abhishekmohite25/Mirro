'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  Layers,
  ShieldCheck,
  Sparkles,
  Users,
  WifiOff,
  Zap,
} from 'lucide-react';
import { getApiBase, getStoredToken, setSession } from '@/lib/api';

export default function LandingPage() {
  const router = useRouter();
  const [hasSession, setHasSession] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);

  useEffect(() => {
    setHasSession(Boolean(getStoredToken()));
  }, []);

  async function launchDemoBoard() {
    setDemoError(null);
    setDemoLoading(true);
    try {
      const res = await fetch(`${getApiBase()}/api/eval/session`, { method: 'POST' });
      const data = (await res.json()) as {
        board_id?: string;
        owner_token?: string;
        error?: string;
      };
      if (!res.ok || !data.board_id || !data.owner_token) {
        throw new Error(data.error ?? 'Demo sandbox is disabled on this server');
      }
      setSession(data.owner_token, {
        id: 'demo-owner',
        email: 'demo@mirro.app',
        name: 'Demo Host',
        avatarColor: '#2563eb',
        createdAt: new Date().toISOString(),
      });
      // Seed a friendly starter Retrospective template right onto the demo board
      await fetch(`${getApiBase()}/api/boards/${data.board_id}/template`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${data.owner_token}`,
        },
        body: JSON.stringify({ templateId: 'retrospective' }),
      }).catch(() => {});
      router.push(`/boards/${data.board_id}`);
    } catch (err) {
      setDemoError(err instanceof Error ? err.message : 'Unable to launch demo board');
    } finally {
      setDemoLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 via-white to-slate-50 text-slate-900">
      {/* Navigation */}
      <nav className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-violet-600 text-base font-bold text-white shadow-md">
            M
          </div>
          <span className="text-xl font-bold tracking-tight">Mirro</span>
        </div>
        <div className="flex items-center gap-3">
          {hasSession ? (
            <Link
              href="/workspaces"
              className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition"
            >
              Open My Workspaces →
            </Link>
          ) : (
            <>
              <Link
                href="/login"
                className="rounded-xl px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 transition"
              >
                Sign In
              </Link>
              <Link
                href="/register"
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition"
              >
                Get Started Free
              </Link>
            </>
          )}
        </div>
      </nav>

      {/* Hero */}
      <main className="mx-auto max-w-6xl px-6 pt-14 pb-20">
        <div className="mx-auto max-w-3xl text-center">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-violet-200 bg-violet-50 px-3.5 py-1 text-xs font-semibold text-violet-700">
            <Sparkles className="h-3.5 w-3.5" />
            Conflict-free CRDT Whiteboard + Undoable AI Facilitator
          </div>
          <h1 className="text-4xl sm:text-6xl font-extrabold tracking-tight text-slate-900 leading-tight">
            Think together in real time.{' '}
            <span className="bg-gradient-to-r from-blue-600 to-violet-600 bg-clip-text text-transparent">
              Let AI structure the chaos.
            </span>
          </h1>
          <p className="mt-5 text-base sm:text-lg text-slate-600 leading-relaxed">
            Run retrospectives, brainstorms, and system design workshops on an infinite 60 FPS canvas
            powered by Yjs CRDTs, offline IndexedDB merging, Redis Pub/Sub horizontal scaling, and an
            async AI facilitator whose edits stay synced and undoable for everyone.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={launchDemoBoard}
              disabled={demoLoading}
              className="flex items-center gap-2 rounded-2xl bg-gradient-to-r from-blue-600 to-violet-600 px-6 py-3.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 hover:opacity-95 disabled:opacity-60 transition"
            >
              <Zap className="h-4 w-4" />
              {demoLoading ? 'Launching live board...' : 'Try Instant Demo Board (1-Click)'}
              <ArrowRight className="h-4 w-4" />
            </button>
            <Link
              href="/register"
              className="rounded-2xl border border-slate-300 bg-white px-6 py-3.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 transition"
            >
              Create Free Account
            </Link>
          </div>
          {demoError && (
            <p className="mt-3 text-xs font-medium text-rose-600">{demoError}</p>
          )}
        </div>

        {/* Live Canvas Mock Preview */}
        <div className="mt-14 rounded-3xl border border-slate-200 bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:20px_20px] bg-slate-50 p-6 sm:p-10 shadow-xl">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-2xl border border-emerald-300 bg-emerald-50/80 p-4 shadow-sm">
              <p className="text-xs font-bold text-emerald-800 mb-2">Start Doing</p>
              <div className="rounded-lg bg-emerald-200/90 p-3 text-xs font-medium text-slate-800 shadow">
                Pair programming on complex PRs
              </div>
            </div>
            <div className="rounded-2xl border border-blue-300 bg-blue-50/80 p-4 shadow-sm">
              <p className="text-xs font-bold text-blue-800 mb-2">AI Architecture Diagram</p>
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-lg border border-sky-500 bg-sky-100 px-2.5 py-2 text-[11px] font-semibold">API Gateway</span>
                <span className="text-slate-400">→</span>
                <span className="rounded-lg border border-rose-400 bg-rose-100 px-2.5 py-2 text-[11px] font-semibold">Redis Cache</span>
              </div>
            </div>
            <div className="rounded-2xl border border-violet-300 bg-violet-50/80 p-4 shadow-sm">
              <p className="text-xs font-bold text-violet-800 mb-2">AI Board Summary</p>
              <div className="rounded-lg bg-amber-200/90 p-3 text-xs font-medium text-slate-800 shadow">
                [HIGH] Ship multi-instance Redis Pub/Sub sync
              </div>
            </div>
          </div>
        </div>

        {/* Feature Grid */}
        <section className="mt-16 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {[
            {
              icon: Users,
              color: 'text-blue-600 bg-blue-50',
              title: 'Zero-Conflict CRDT Sync',
              desc: '10+ concurrent editors on Yjs Y.Map & Y.Text with live awareness cursors and per-user undo.',
            },
            {
              icon: Layers,
              color: 'text-emerald-600 bg-emerald-50',
              title: '2,000+ Objects @ 60 FPS',
              desc: 'Custom HTML5 2D Canvas with rbush R-tree incremental updates, frustum culling, and 3-tier LOD.',
            },
            {
              icon: Sparkles,
              color: 'text-violet-600 bg-violet-50',
              title: 'Undoable AI Facilitator',
              desc: 'Cluster stickies, generate Dagre diagrams, summarize boards, critique designs, or dictate ideas by voice.',
            },
            {
              icon: WifiOff,
              color: 'text-amber-600 bg-amber-50',
              title: 'Offline-First + Version History',
              desc: 'Keep editing offline in IndexedDB with State Vector delta merge and CRDT-safe snapshot restore.',
            },
          ].map((f) => {
            const Icon = f.icon;
            return (
              <div key={f.title} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className={`mb-3 flex h-10 w-10 items-center justify-center rounded-xl ${f.color}`}>
                  <Icon className="h-5 w-5" />
                </div>
                <h3 className="text-sm font-bold text-slate-900">{f.title}</h3>
                <p className="mt-1.5 text-xs text-slate-500 leading-relaxed">{f.desc}</p>
              </div>
            );
          })}
        </section>

        {/* Architecture Badge Footer */}
        <footer className="mt-16 flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-6 text-xs text-slate-500">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            <span>Server-side RBAC on REST & WebSockets · Horizontally scaled via Redis Pub/Sub</span>
          </div>
          <span>Next.js 15 · Fastify · Yjs · PostgreSQL 16 · Redis 7 · BullMQ</span>
        </footer>
      </main>
    </div>
  );
}
