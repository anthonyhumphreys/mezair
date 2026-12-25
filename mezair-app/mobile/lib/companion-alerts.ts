import type { MobileOverview } from '../../src/shared/types';

type Alert = { id: string; body: string; thread?: string; route: string; host: string };
export function createAlertFeed() {
  const seen = new Set<string>();
  let host = '';
  let workspace = '';
  return (id: string, overview: MobileOverview, focused: string | null) => {
    const alerts: Alert[] = [];
    const baseline = host !== id;
    const changed = workspace !== (overview.activeWorkspace?.id ?? '');
    if (baseline) seen.clear();
    host = id;
    workspace = overview.activeWorkspace?.id ?? '';
    const add = (key: string, body: string, thread?: string, route = 'chats', silent = false) => {
      if (seen.has(key)) return;
      seen.add(key);
      if (seen.size > 512) seen.delete(seen.values().next().value!);
      if (!baseline && !silent && (!thread || thread !== focused))
        alerts.push({ id: host + ':' + key, host, body, route, ...(thread ? { thread } : {}) });
    };
    const threadFor = (sessionId: string) =>
      overview.activeSessions.find((s) => s.id === sessionId)?.appThreadId ??
      overview.threads.find((t) => t.activeSessionId === sessionId)?.id;
    for (const a of overview.pendingApprovals)
      add(
        'approval:' + a.sessionId + ':' + a.requestKey + ':' + a.createdAt,
        'An agent needs approval.',
        threadFor(a.sessionId),
        'approvals',
      );
    for (const thread of overview.threads) {
      const state = thread.attentionState;
      if (
        !thread.attentionUpdatedAt ||
        (state !== 'input' && state !== 'complete' && state !== 'failed')
      )
        continue;
      const body = {
        input: 'An agent needs your input.',
        complete: 'A task finished.',
        failed: 'A task failed. Review the result.',
      }[state];
      add('thread:' + thread.id + ':' + state + ':' + thread.attentionUpdatedAt, body, thread.id);
    }
    for (const run of overview.recentRuns) {
      if (run.source === 'chat') continue;
      if (run.status === 'completed' || run.status === 'failed')
        add(
          'run:' + run.id + ':' + run.status,
          run.status === 'completed' ? 'A task finished.' : 'A task failed. Review the result.',
          run.threadId ?? (run.sessionId ? threadFor(run.sessionId) : undefined),
          'work',
          changed,
        );
    }
    for (const n of overview.notifications)
      if (n.type === 'handover' && n.threadId)
        add('handover:' + n.id, 'A shared conversation is ready.', n.threadId);
    return alerts;
  };
}
