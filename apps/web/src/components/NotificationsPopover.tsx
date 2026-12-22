'use client';

import { Bell, CheckCheck } from 'lucide-react';
import type { NotificationDto } from '@mirro/shared';

interface NotificationsPopoverProps {
  notifications: NotificationDto[];
  onMarkAllRead: () => void;
  onSelect: (n: NotificationDto) => void;
}

export function NotificationsPopover({
  notifications,
  onMarkAllRead,
  onSelect,
}: NotificationsPopoverProps) {
  return (
    <div className="fixed top-16 right-40 z-40 w-80 rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
          <Bell className="h-3.5 w-3.5 text-blue-600" />
          Notifications
        </div>
        <button
          onClick={onMarkAllRead}
          className="flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline"
        >
          <CheckCheck className="h-3 w-3" />
          Mark all read
        </button>
      </div>
      <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
        {notifications.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">All caught up!</p>
        ) : (
          notifications.map((n) => (
            <button
              key={n.id}
              onClick={() => onSelect(n)}
              className={`w-full px-4 py-3 text-left hover:bg-slate-50 transition ${
                n.readAt ? 'opacity-65' : 'bg-blue-50/40'
              }`}
            >
              <p className="text-xs font-semibold text-slate-800">
                {String(n.payload.authorName ?? 'Someone')} mentioned you
              </p>
              <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-500">
                {String(n.payload.snippet ?? '')}
              </p>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
