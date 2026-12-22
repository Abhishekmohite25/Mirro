'use client';

import { useState } from 'react';
import { Check, Copy, Link2, Trash2, UserPlus, X } from 'lucide-react';
import type { BoardMemberDto, Role, ShareLinkDto } from '@mirro/shared';
import { api } from '@/lib/api';

interface ShareModalProps {
  boardId: string;
  role: Role;
  members: BoardMemberDto[];
  shareLinks: ShareLinkDto[];
  onRefresh: () => void;
  onClose: () => void;
}

export function ShareModal({
  boardId,
  role,
  members,
  shareLinks,
  onRefresh,
  onClose,
}: ShareModalProps) {
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('editor');
  const [linkRole, setLinkRole] = useState<Exclude<Role, 'owner'>>('viewer');
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isOwner = role === 'owner';

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.addMember(boardId, email.trim(), inviteRole);
      setEmail('');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invite failed');
    }
  }

  async function handleCreateLink() {
    setError(null);
    try {
      const { link } = await api.createShareLink(boardId, linkRole, 24 * 7);
      const fullUrl = `${window.location.origin}/share/${link.token}`;
      setCreatedUrl(fullUrl);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create link');
    }
  }

  async function copyUrl() {
    if (!createdUrl) return;
    await navigator.clipboard.writeText(createdUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">Share & Permissions</h2>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 max-h-[75vh] overflow-y-auto">
          {error && (
            <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          {isOwner && (
            <form onSubmit={handleInvite} className="space-y-2">
              <label className="text-xs font-semibold text-slate-700">Invite registered user</label>
              <div className="flex gap-2">
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="teammate@company.com"
                  className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none"
                />
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as Role)}
                  className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs"
                >
                  <option value="editor">Editor</option>
                  <option value="commenter">Commenter</option>
                  <option value="viewer">Viewer</option>
                </select>
                <button
                  type="submit"
                  className="flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  Add
                </button>
              </div>
            </form>
          )}

          {/* Member list */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-700">Board Members</h3>
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {members.map((m) => (
                <div key={m.userId} className="flex items-center justify-between px-3 py-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      style={{ backgroundColor: m.avatarColor }}
                      className="h-7 w-7 rounded-full flex items-center justify-center text-xs font-bold text-white"
                    >
                      {m.name.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-800">{m.name}</p>
                      <p className="truncate text-[11px] text-slate-400">{m.email}</p>
                    </div>
                  </div>
                  {isOwner && m.role !== 'owner' ? (
                    <div className="flex items-center gap-1.5">
                      <select
                        value={m.role}
                        onChange={async (e) => {
                          await api.updateMemberRole(boardId, m.userId, e.target.value as Role);
                          onRefresh();
                        }}
                        className="rounded-md border border-slate-200 px-2 py-1 text-[11px]"
                      >
                        <option value="editor">editor</option>
                        <option value="commenter">commenter</option>
                        <option value="viewer">viewer</option>
                      </select>
                      <button
                        onClick={async () => {
                          await api.removeMember(boardId, m.userId);
                          onRefresh();
                        }}
                        title="Remove member"
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium capitalize text-slate-600">
                      {m.role}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Share Links */}
          {isOwner && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-700">Role-Scoped Share Links</h3>
              <div className="flex gap-2">
                <select
                  value={linkRole}
                  onChange={(e) => setLinkRole(e.target.value as Exclude<Role, 'owner'>)}
                  className="rounded-lg border border-slate-200 px-3 py-2 text-xs flex-1"
                >
                  <option value="viewer">Anyone with link: Viewer</option>
                  <option value="commenter">Anyone with link: Commenter</option>
                  <option value="editor">Anyone with link: Editor</option>
                </select>
                <button
                  onClick={handleCreateLink}
                  className="flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  Create Link
                </button>
              </div>

              {createdUrl && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5">
                  <input
                    readOnly
                    value={createdUrl}
                    className="flex-1 bg-transparent text-xs text-emerald-900 focus:outline-none"
                  />
                  <button
                    onClick={copyUrl}
                    className="flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                  >
                    {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              )}

              {shareLinks.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {shareLinks.map((l) => (
                    <div
                      key={l.id}
                      className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs"
                    >
                      <div>
                        <span className="font-medium capitalize text-slate-800">{l.role} link</span>
                        {l.revokedAt && (
                          <span className="ml-2 text-[10px] font-semibold text-rose-500">Revoked</span>
                        )}
                      </div>
                      {!l.revokedAt && (
                        <button
                          onClick={async () => {
                            await api.revokeShareLink(boardId, l.id);
                            onRefresh();
                          }}
                          className="text-rose-500 hover:text-rose-700"
                          title="Revoke link"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
