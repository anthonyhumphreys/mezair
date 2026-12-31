import { useEffect, useReducer } from 'react';
import type { ApprovalRecord } from '../../shared/sync-runtime';

/** Retire expired controls locally even when the socket goes quiet. The server decides every action. */
export function useApprovalDeadlines(rows: ApprovalRecord[]): ApprovalRecord[] {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  const now = Date.now();
  let next = Infinity;
  const visible = rows.map((row): ApprovalRecord => {
    if (row.state !== 'pending') return row;
    const until = Date.parse(row.expiresAt);
    if (!(until > now)) return { ...row, state: 'expired' };
    next = Math.min(next, until);
    return row;
  });
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(tick, Math.max(0, next - Date.now()) + 1);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [next]);
  return visible;
}
