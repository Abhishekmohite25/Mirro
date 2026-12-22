'use client';

import { useState } from 'react';
import {
  Bell,
  ChevronLeft,
  Download,
  Grid3X3,
  History,
  Keyboard,
  LayoutTemplate,
  MessageSquare,
  Redo2,
  Share2,
  Sparkles,
  Undo2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import Link from 'next/link';
import type { Role, TemplateId } from '@mirro/shared';
import type { ConnectionStatus } from '@/collab/provider';

interface TopBarProps {
  boardTitle: string;
  role: Role;
  status: ConnectionStatus;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onRenameBoard: (newTitle: string) => void;
  peers: Array<{ name: string; color: string; cursor?: { x: number; y: number } | null }>;
  onJumpToPeer: (cursor: { x: number; y: number }) => void;
  snapToGrid: boolean;
  onToggleSnap: () => void;
  onOpenShortcuts: () => void;
  openCommentCount: number;
  activePanel: 'ai' | 'comments' | 'history' | null;
  onTogglePanel: (panel: 'ai' | 'comments' | 'history') => void;
  onOpenShare: () => void;
  onApplyTemplate: (tpl: TemplateId) => void;
  onExport: (fmt: 'png' | 'svg' | 'pdf') => void;
  unreadNotifications: number;
  onToggleNotifications: () => void;
}

const ROLE_STYLES: Record<Role, string> = {
  owner: 'bg-blue-50 text-blue-700 border-blue-200',
  editor: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  commenter: 'bg-amber-50 text-amber-700 border-amber-200',
  viewer: 'bg-slate-100 text-slate-600 border-slate-200',
};

export function TopBar(props: TopBarProps) {
  const [showTpl, setShowTpl] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(props.boardTitle);
  const canWrite = props.role === 'owner' || props.role === 'editor';

  return (
    <header className="fixed top-3 left-3 right-3 z-30 flex items-center justify-between gap-2 pointer-events-none">
      {/* Left group: back + title + status */}
      <div className="pointer-events-auto flex items-center gap-2 rounded-2xl bg-white/95 backdrop-blur border border-slate-200 px-3 py-2 shadow-hud">
        <Link
          href="/workspaces"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          title="Back to Workspaces"
        >
          <ChevronLeft className="h-4 w-4" />
        </Link>
        <div className="flex items-center gap-2">
          <div className="h-6 w-6 rounded-md bg-gradient-to-br from-blue-600 to-violet-600 flex items-center justify-center text-white text-xs font-bold">
            M
          </div>
          {editingTitle && canWrite ? (
            <input
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => {
                setEditingTitle(false);
                if (titleDraft.trim() && titleDraft.trim() !== props.boardTitle) {
                  props.onRenameBoard(titleDraft.trim());
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') {
                  setTitleDraft(props.boardTitle);
                  setEditingTitle(false);
                }
              }}
              className="w-40 rounded-md border border-blue-400 px-1.5 py-0.5 text-sm font-semibold text-slate-900 focus:outline-none"
            />
          ) : (
            <button
              onClick={() => {
                if (!canWrite) return;
                setTitleDraft(props.boardTitle);
                setEditingTitle(true);
              }}
              title={canWrite ? 'Click to rename board' : props.boardTitle}
              className="max-w-[180px] truncate text-sm font-semibold text-slate-900 hover:text-blue-600"
            >
              {props.boardTitle}
            </button>
          )}
        </div>
        <span className={`hidden sm:inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${ROLE_STYLES[props.role]}`}>
          {props.role}
        </span>
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
            props.status === 'connected'
              ? 'bg-emerald-50 text-emerald-700'
              : props.status === 'connecting'
                ? 'bg-amber-50 text-amber-700'
                : 'bg-rose-50 text-rose-700'
          }`}
        >
          {props.status === 'connected' ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
          <span className="hidden md:inline capitalize">{props.status}</span>
        </span>
      </div>

      {/* Right group: undo/redo, presence, actions */}
      <div className="pointer-events-auto flex items-center gap-1.5 rounded-2xl bg-white/95 backdrop-blur border border-slate-200 px-2.5 py-1.5 shadow-hud">
        {/* Presence Avatars */}
        {props.peers.length > 0 && (
          <div className="hidden lg:flex items-center -space-x-2 mr-1.5">
            {props.peers.slice(0, 5).map((p, i) => (
              <button
                key={i}
                title={p.cursor ? `Jump to ${p.name}` : p.name}
                onClick={() => {
                  if (p.cursor) props.onJumpToPeer(p.cursor);
                }}
                style={{ backgroundColor: p.color }}
                className="h-7 w-7 rounded-full border-2 border-white flex items-center justify-center text-[11px] font-bold text-white shadow-sm hover:scale-110 transition"
              >
                {p.name.slice(0, 1).toUpperCase()}
              </button>
            ))}
            {props.peers.length > 5 && (
              <div className="h-7 w-7 rounded-full border-2 border-white bg-slate-200 flex items-center justify-center text-[10px] font-semibold text-slate-700">
                +{props.peers.length - 5}
              </div>
            )}
          </div>
        )}

        <button
          onClick={props.onUndo}
          disabled={!props.canUndo}
          title="Undo (Ctrl+Z)"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:text-slate-300"
        >
          <Undo2 className="h-4 w-4" />
        </button>
        <button
          onClick={props.onRedo}
          disabled={!props.canRedo}
          title="Redo (Ctrl+Y)"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:text-slate-300"
        >
          <Redo2 className="h-4 w-4" />
        </button>

        <div className="mx-1 h-5 w-px bg-slate-200" />

        {/* Templates dropdown */}
        {canWrite && (
          <div className="relative">
            <button
              onClick={() => {
                setShowTpl(!showTpl);
                setShowExport(false);
              }}
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <LayoutTemplate className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Templates</span>
            </button>
            {showTpl && (
              <div className="absolute right-0 mt-2 w-48 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg z-40">
                <button
                  onClick={() => {
                    props.onApplyTemplate('retrospective');
                    setShowTpl(false);
                  }}
                  className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Sprint Retrospective
                </button>
                <button
                  onClick={() => {
                    props.onApplyTemplate('user-journey');
                    setShowTpl(false);
                  }}
                  className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  User Journey Map
                </button>
              </div>
            )}
          </div>
        )}

        {/* Export dropdown */}
        <div className="relative">
          <button
            onClick={() => {
              setShowExport(!showExport);
              setShowTpl(false);
            }}
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">Export</span>
          </button>
          {showExport && (
            <div className="absolute right-0 mt-2 w-36 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg z-40">
              {(['png', 'svg', 'pdf'] as const).map((fmt) => (
                <button
                  key={fmt}
                  onClick={() => {
                    props.onExport(fmt);
                    setShowExport(false);
                  }}
                  className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium uppercase text-slate-700 hover:bg-slate-100"
                >
                  Export {fmt}
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          onClick={props.onToggleSnap}
          title={props.snapToGrid ? 'Snap to Grid ON (G)' : 'Snap to Grid OFF (G)'}
          className={`hidden sm:flex h-8 w-8 items-center justify-center rounded-lg transition ${
            props.snapToGrid ? 'bg-blue-50 text-blue-600' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <Grid3X3 className="h-4 w-4" />
        </button>

        <button
          onClick={props.onOpenShortcuts}
          title="Keyboard Shortcuts (?)"
          className="hidden sm:flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
        >
          <Keyboard className="h-4 w-4" />
        </button>

        <button
          onClick={() => props.onTogglePanel('history')}
          title="Version History"
          className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
            props.activePanel === 'history'
              ? 'bg-slate-900 text-white'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <History className="h-4 w-4" />
        </button>

        <button
          onClick={() => props.onTogglePanel('comments')}
          title="Comments & @mentions"
          className={`relative flex h-8 w-8 items-center justify-center rounded-lg transition ${
            props.activePanel === 'comments'
              ? 'bg-slate-900 text-white'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <MessageSquare className="h-4 w-4" />
          {props.openCommentCount > 0 && (
            <span className="absolute top-0.5 right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-violet-600 px-1 text-[10px] font-bold text-white">
              {props.openCommentCount}
            </span>
          )}
        </button>

        <button
          onClick={props.onToggleNotifications}
          title="Notifications"
          className="relative flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
        >
          <Bell className="h-4 w-4" />
          {props.unreadNotifications > 0 && (
            <span className="absolute top-0.5 right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
              {props.unreadNotifications}
            </span>
          )}
        </button>

        <button
          onClick={() => props.onTogglePanel('ai')}
          className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
            props.activePanel === 'ai'
              ? 'bg-violet-600 text-white shadow-sm'
              : 'bg-violet-50 text-violet-700 hover:bg-violet-100'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span>AI Facilitator</span>
        </button>

        <button
          onClick={props.onOpenShare}
          className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition"
        >
          <Share2 className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Share</span>
        </button>
      </div>
    </header>
  );
}
