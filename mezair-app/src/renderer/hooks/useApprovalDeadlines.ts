import { useEffect, useReducer } from 'react';
import type { ApprovalRecord } from '../../shared/sync-runtime';

/** A shared detail read may have started before another window's decision.
 * Retain only the displayed state for that exact action until the view resets. */
export function preserveApprovalDecisions(
  previous: ApprovalRecord[],
  incoming: ApprovalRecord[],
): ApprovalRecord[] {
  if (!previous.length || !incoming.some((row) => row.state === 'pending')) return incoming;
  const prior = new Map(previous.map((row) => [row.id, row]));
  return incoming.map((row) => {
    if (row.state !== 'pending') return row;
    const decision = prior.get(row.id);
    return decision &&
      (decision.state === 'approved' || decision.state === 'denied') &&
      decision.jobId === row.jobId &&
      decision.attemptId === row.attemptId &&
      decision.generation === row.generation &&
      decision.actionDigest === row.actionDigest
      ? { ...row, state: decision.state }
      : row;
  });
}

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
