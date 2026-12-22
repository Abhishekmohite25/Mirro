import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Mirro — Realtime Collaborative Whiteboard',
  description: 'Infinite collaborative whiteboard with Yjs CRDT sync and an AI facilitator.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased overflow-x-hidden">{children}</body>
    </html>
  );
}
