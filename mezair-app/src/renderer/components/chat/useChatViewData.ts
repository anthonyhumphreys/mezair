import { useEffect, useState } from 'react';
import type { AgentRunSummary, CodexSession } from '../../../shared/types';
import { pollWhileVisible } from '../../utils/visible-polling';
import { applyExecutionLifecycle } from '../../utils/execution-topology';

/**
 * Data subscriptions for ChatView — extracted (Phase 5 split):
 * active session polling and the execution
 * lifecycle event reducer that feeds the Activity panel topology.
 */
export function useChatViewData() {
  const [activeSessions, setActiveSessions] = useState<CodexSession[]>([]);
  const [executionSessionStates, setExecutionSessionStates] = useState<
    Parameters<typeof applyExecutionLifecycle>[0]
  >({});

  useEffect(
    () =>
      window.mezair.chat.onEvent((event) => {
        setExecutionSessionStates((states) => applyExecutionLifecycle(states, event));
      }),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      return window.mezair.chat
        .listActiveSessions()
        .then((sessions) => {
          if (!cancelled) setActiveSessions(sessions.filter((item) => item.status !== 'error'));
        })
        .catch(() => {
          if (!cancelled) setActiveSessions([]);
        });
    };
    const stop = pollWhileVisible(refresh, 5000);
    return () => {
      cancelled = true;
      stop();
    };
  }, []);

  return { activeSessions, executionSessionStates, setExecutionSessionStates };
}

/** Only the visible Activity history needs workspace-wide evidence counts. */
export function useRecentRuns(workspaceId: string | undefined) {
  const [history, setHistory] = useState<{ workspaceId: string; runs: AgentRunSummary[] }>();

  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;
    const stop = pollWhileVisible(async () => {
      const runs = await window.mezair.agentRuns.list(workspaceId, 20).catch(() => []);
      if (!cancelled) setHistory({ workspaceId, runs });
    }, 10_000);
    return () => {
      cancelled = true;
      stop();
    };
  }, [workspaceId]);

  if (!workspaceId) return [];
  return history?.workspaceId === workspaceId ? history.runs : undefined;
}
