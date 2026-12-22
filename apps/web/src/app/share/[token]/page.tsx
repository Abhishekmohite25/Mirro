'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { api, setSession } from '@/lib/api';

export default function ShareRedeemPage() {
  const params = useParams<{ token: string }>();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = params?.token;
    if (!token) return;
    api
      .redeemShareLink(token)
      .then((res) => {
        setSession(res.token, res.user);
        router.replace(`/boards/${res.boardId}`);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Invalid or expired share link');
      });
  }, [params?.token, router]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm max-w-sm">
        {error ? (
          <>
            <h1 className="text-base font-bold text-rose-600">Link Unavailable</h1>
            <p className="mt-2 text-xs text-slate-600">{error}</p>
          </>
        ) : (
          <p className="text-sm font-medium text-slate-600">Joining shared board...</p>
        )}
      </div>
    </div>
  );
}
