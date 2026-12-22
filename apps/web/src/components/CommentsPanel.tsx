'use client';

import { useState } from 'react';
import { CheckCircle2, MessageSquare, Send, X } from 'lucide-react';
import type { BoardMemberDto, CommentDto, Role } from '@mirro/shared';
import { api } from '@/lib/api';

interface CommentsPanelProps {
  boardId: string;
  role: Role;
  selectedObjectId: string | null;
  comments: CommentDto[];
  members: BoardMemberDto[];
  onRefresh: () => void;
  onFocusObject: (objectId: string) => void;
  onClose: () => void;
}

export function CommentsPanel({
  boardId,
  role,
  selectedObjectId,
  comments,
  members,
  onRefresh,
  onFocusObject,
  onClose,
}: CommentsPanelProps) {
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'open' | 'selected'>('all');
  const [submitting, setSubmitting] = useState(false);

  const canPost = role === 'owner' || role === 'editor' || role === 'commenter';

  // Group top-level comments and replies
  const roots = comments.filter((c) => {
    if (c.parentCommentId) return false;
    if (filter === 'open') return !c.resolvedAt;
    if (filter === 'selected') return selectedObjectId ? c.objectId === selectedObjectId : false;
    return true;
  });
  const repliesByParent = new Map<string, CommentDto[]>();
  for (const c of comments) {
    if (!c.parentCommentId) continue;
    const arr = repliesByParent.get(c.parentCommentId) ?? [];
    arr.push(c);
    repliesByParent.set(c.parentCommentId, arr);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim() || !canPost) return;
    const targetObj = replyTo
      ? comments.find((c) => c.id === replyTo)?.objectId ?? selectedObjectId ?? 'board'
      : selectedObjectId ?? 'board';
    setSubmitting(true);
    try {
      await api.createComment(boardId, targetObj, draft.trim(), replyTo);
      setDraft('');
      setReplyTo(null);
      onRefresh();
    } finally {
      setSubmitting(false);
    }
  }

  async function toggleResolve(c: CommentDto) {
    await api.resolveComment(boardId, c.id, !c.resolvedAt);
    onRefresh();
  }

  return (
    <aside className="fixed top-20 right-4 bottom-16 w-[340px] z-30 flex flex-col rounded-2xl bg-white/98 backdrop-blur border border-slate-200 shadow-hud overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-blue-600" />
          <h2 className="text-sm font-semibold text-slate-900">Comments</h2>
        </div>
        <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex items-center gap-1 border-b border-slate-100 bg-slate-50 px-3 py-2">
        {(['all', 'open', 'selected'] as const).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize transition ${
              filter === f
                ? 'bg-slate-900 text-white'
                : 'text-slate-500 hover:bg-slate-200/70'
            }`}
          >
            {f}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {roots.length === 0 ? (
          <p className="py-8 text-center text-xs text-slate-400">
            No comments yet. Select an object and start a thread! Use @name to mention teammates.
          </p>
        ) : (
          roots.map((c) => {
            const replies = repliesByParent.get(c.id) ?? [];
            return (
              <div
                key={c.id}
                className={`rounded-xl border p-3 space-y-2 ${
                  c.resolvedAt ? 'border-slate-100 bg-slate-50 opacity-70' : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div
                      style={{ backgroundColor: c.authorAvatarColor }}
                      className="h-6 w-6 shrink-0 rounded-full flex items-center justify-center text-[10px] font-bold text-white"
                    >
                      {c.authorName.slice(0, 1).toUpperCase()}
                    </div>
                    <span className="truncate text-xs font-semibold text-slate-800">{c.authorName}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    {c.objectId !== 'board' && (
                      <button
                        onClick={() => onFocusObject(c.objectId)}
                        className="rounded px-1.5 py-0.5 text-[10px] font-medium text-blue-600 hover:bg-blue-50"
                      >
                        Jump
                      </button>
                    )}
                    {canPost && (
                      <button
                        onClick={() => toggleResolve(c)}
                        title={c.resolvedAt ? 'Reopen' : 'Resolve'}
                        className={`p-0.5 rounded ${c.resolvedAt ? 'text-emerald-600' : 'text-slate-400 hover:text-emerald-600'}`}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <p className="whitespace-pre-wrap text-xs text-slate-700">{c.body}</p>

                {replies.length > 0 && (
                  <div className="border-l-2 border-slate-200 pl-2.5 space-y-1.5 mt-2">
                    {replies.map((r) => (
                      <div key={r.id} className="text-xs">
                        <span className="font-semibold text-slate-800">{r.authorName}: </span>
                        <span className="text-slate-600">{r.body}</span>
                      </div>
                    ))}
                  </div>
                )}

                {canPost && (
                  <button
                    onClick={() => setReplyTo(c.id)}
                    className="text-[10px] font-semibold text-slate-500 hover:text-blue-600"
                  >
                    Reply
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {canPost && (
        <form onSubmit={handleSubmit} className="border-t border-slate-200 p-3 space-y-2 bg-slate-50/70">
          {replyTo && (
            <div className="flex items-center justify-between text-[11px] text-blue-600">
              <span>Replying to thread...</span>
              <button type="button" onClick={() => setReplyTo(null)} className="hover:underline">
                Cancel
              </button>
            </div>
          )}
          {!replyTo && (
            <div className="flex flex-wrap gap-1">
              {members.slice(0, 4).map((m) => (
                <button
                  key={m.userId}
                  type="button"
                  onClick={() => setDraft((d) => `${d}@${m.name.split(' ')[0]} `)}
                  className="rounded-full bg-white border border-slate-200 px-2 py-0.5 text-[10px] text-slate-600 hover:border-blue-400"
                >
                  @{m.name.split(' ')[0]}
                </button>
              ))}
            </div>
          )}
          <div className="flex gap-1.5">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={selectedObjectId ? 'Comment on selected object...' : 'Add a board comment...'}
              className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs focus:border-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!draft.trim() || submitting}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>
      )}
    </aside>
  );
}
