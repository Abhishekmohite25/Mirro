'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { LayoutGrid, LogOut, Plus, Sparkles } from 'lucide-react';
import type { BoardDto, TemplateId, UserDto, WorkspaceDto } from '@mirro/shared';
import { api, clearSession, getStoredToken, getStoredUser } from '@/lib/api';

export default function WorkspacesPage() {
  const router = useRouter();
  const [user, setUser] = useState<UserDto | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const [selectedWs, setSelectedWs] = useState<string | null>(null);
  const [boards, setBoards] = useState<BoardDto[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  const loadBoards = useCallback(async (wsId: string) => {
    const { boards: list } = await api.listBoards(wsId);
    setBoards(list);
  }, []);

  useEffect(() => {
    if (!getStoredToken()) {
      router.replace('/login');
      return;
    }
    setUser(getStoredUser());
    api
      .listWorkspaces()
      .then(({ workspaces: wsList }) => {
        setWorkspaces(wsList);
        if (wsList.length > 0) {
          setSelectedWs(wsList[0].id);
          return loadBoards(wsList[0].id);
        }
      })
      .catch(() => {
        clearSession();
        router.replace('/login');
      })
      .finally(() => setLoading(false));
  }, [router, loadBoards]);

  async function handleCreateBoard(template?: TemplateId) {
    if (!selectedWs) return;
    setCreating(true);
    try {
      const title =
        newTitle.trim() ||
        (template === 'retrospective'
          ? 'Sprint Retrospective'
          : template === 'user-journey'
            ? 'User Journey Map'
            : 'Untitled Board');
      const { board } = await api.createBoard(selectedWs, title, template);
      setNewTitle('');
      router.push(`/boards/${board.id}`);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-violet-600 text-sm font-bold text-white">
              M
            </div>
            <span className="text-lg font-bold text-slate-900">Mirro</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium text-slate-600">{user?.name}</span>
            <button
              onClick={() => {
                clearSession();
                router.push('/login');
              }}
              className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-8 space-y-8">
        {/* Quick start templates */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-violet-600" />
              Start a new board
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <input
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Board title (optional)"
              className="w-64 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
            />
            <button
              disabled={creating || !selectedWs}
              onClick={() => handleCreateBoard(undefined)}
              className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              <Plus className="h-4 w-4" />
              Blank Board
            </button>
            <button
              disabled={creating || !selectedWs}
              onClick={() => handleCreateBoard('retrospective')}
              className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-60"
            >
              Retrospective Template
            </button>
            <button
              disabled={creating || !selectedWs}
              onClick={() => handleCreateBoard('user-journey')}
              className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-2 text-sm font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-60"
            >
              User Journey Template
            </button>
          </div>
        </section>

        {/* Workspace tabs + board grid */}
        <section className="space-y-4">
          <div className="flex items-center gap-2 border-b border-slate-200 pb-2">
            {workspaces.map((ws) => (
              <button
                key={ws.id}
                onClick={() => {
                  setSelectedWs(ws.id);
                  void loadBoards(ws.id);
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  selectedWs === ws.id
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-200/70'
                }`}
              >
                {ws.name}
              </button>
            ))}
          </div>

          {loading ? (
            <p className="text-sm text-slate-500">Loading boards...</p>
          ) : boards.length === 0 ? (
            <div className="rounded-2xl border-2 border-dashed border-slate-200 py-16 text-center">
              <LayoutGrid className="mx-auto h-8 w-8 text-slate-300" />
              <p className="mt-2 text-sm font-medium text-slate-600">No boards yet</p>
              <p className="text-xs text-slate-400">Create a blank board or pick a starter template above.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {boards.map((b) => (
                <Link
                  key={b.id}
                  href={`/boards/${b.id}`}
                  className="group rounded-2xl border border-slate-200 bg-white p-5 shadow-sm hover:border-blue-400 hover:shadow-md transition"
                >
                  <div className="mb-3 h-28 rounded-xl bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:16px_16px] bg-slate-50 border border-slate-100 flex items-center justify-center">
                    <span className="rounded-full bg-white/90 px-3 py-1 text-[11px] font-medium text-slate-500 shadow-sm group-hover:text-blue-600">
                      Open Canvas →
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="truncate text-sm font-semibold text-slate-900">{b.title}</h3>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium capitalize text-slate-600">
                      {b.role ?? 'viewer'}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    Updated {new Date(b.updatedAt).toLocaleDateString()}
                  </p>
                </Link>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
