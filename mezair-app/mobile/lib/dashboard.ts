import type {
  AgentProvider,
  CodexSession,
  MobileApprovalRequest,
  MobileChatThreadSummary,
  MobileOverview,
} from '../../src/shared/types';

// Older hosts and cached snapshots can carry a system marker instead of dialogue.
export function threadPreview(thread: MobileChatThreadSummary, fallback?: string): string {
  const preview = thread.preview?.replace(/\s+/g, ' ').trim();
  if (
    preview &&
    !/^(turn_outcome|command_exec|tool_call|follow_up_delivery|agent_ui_intent|thread_status|thinking|usage_context|plan_update)$/.test(
      preview,
    )
  )
    return preview;
  return fallback ?? (thread.messageCount === 1 ? '1 message' : thread.messageCount + ' messages');
}

export interface DashboardItem {
  id: string;
  kind: 'approval' | 'failed' | 'running' | 'thread';
  title: string;
  detail: string;
  workspaceName?: string;
  provider?: AgentProvider;
  threadId?: string;
}

export interface WorkspaceCard {
  id: string;
  name: string;
  repoCount: number;
  approvals: number;
  failed: number;
  running: number;
  /** Newest activity among the threads the host returned, which is its latest 40. */
  lastActivityAt?: string;
}

export interface Dashboard {
  attention: DashboardItem[];
  running: DashboardItem[];
  recent: DashboardItem[];
  workspaces: WorkspaceCard[];
}

type Input = Pick<MobileOverview, 'workspaces' | 'activeSessions' | 'pendingApprovals' | 'threads'>;

/** Activity across every workspace, or one of them. Each thread appears in one section only. */
export function buildDashboard(
  overview: Input,
  options: { workspaceId?: string; recent?: number } = {},
): Dashboard {
  const { workspaceId, recent: recentLimit = 5 } = options;
  const names = new Map(overview.workspaces.map((workspace) => [workspace.id, workspace.name]));
  const sessions = new Map(overview.activeSessions.map((session) => [session.id, session]));
  const byId = new Map(overview.threads.map((thread) => [thread.id, thread]));
  const bySession = new Map(
    overview.threads.flatMap((thread) =>
      thread.activeSessionId ? [[thread.activeSessionId, thread] as const] : [],
    ),
  );
  const threadOf = (session: CodexSession | undefined): MobileChatThreadSummary | undefined =>
    session && (byId.get(session.appThreadId ?? '') ?? bySession.get(session.id));
  // The host names an approval's workspace only for the selected one, so prefer the session.
  const workspaceOf = (session: CodexSession | undefined, fallback?: string) =>
    session?.workspaceId ?? threadOf(session)?.workspaceId ?? fallback;
  const inScope = (id: string | undefined) => !workspaceId || id === workspaceId;

  const cards = new Map<string, WorkspaceCard>(
    overview.workspaces.map(({ id, name, repoCount }) => [
      id,
      { id, name, repoCount, approvals: 0, failed: 0, running: 0 },
    ]),
  );
  const count = (id: string | undefined, key: 'approvals' | 'failed' | 'running') => {
    const card = id ? cards.get(id) : undefined;
    if (card) card[key] += 1;
  };

  const attention: DashboardItem[] = [];
  const running: DashboardItem[] = [];
  const shown = new Set<string>();
  const waiting = new Set<string>();

  for (const approval of overview.pendingApprovals) {
    const session = sessions.get(approval.sessionId);
    const id = workspaceOf(session, approval.workspaceId);
    waiting.add(approval.sessionId);
    count(id, 'approvals');
    if (!inScope(id)) continue;
    const thread = threadOf(session) ?? bySession.get(approval.sessionId);
    if (thread) shown.add(thread.id);
    attention.push({
      id: `approval:${approval.sessionId}:${approval.requestKey}`,
      kind: 'approval',
      title: thread?.title ?? approvalTitle(approval),
      detail: approval.command ?? approval.reason ?? approvalTitle(approval),
      workspaceName: names.get(id ?? '') ?? approval.workspaceName,
      provider: session?.provider,
      threadId: thread?.id ?? session?.appThreadId,
    });
  }

  for (const session of overview.activeSessions) {
    const failed = session.status === 'error';
    const active = session.status === 'busy' || session.status === 'starting';
    if ((!failed && !active) || waiting.has(session.id)) continue;
    const id = workspaceOf(session);
    count(id, failed ? 'failed' : 'running');
    if (!inScope(id)) continue;
    const thread = threadOf(session);
    if (thread) shown.add(thread.id);
    (failed ? attention : running).push({
      id: session.id,
      kind: failed ? 'failed' : 'running',
      title: thread?.title ?? 'Untitled session',
      detail: failed
        ? 'The agent stopped with an error'
        : session.status === 'starting'
          ? 'Starting…'
          : thread
            ? threadPreview(thread, 'Working…')
            : 'Working…',
      workspaceName: names.get(id ?? ''),
      provider: session.provider,
      threadId: thread?.id ?? session.appThreadId,
    });
  }

  const threads = [...overview.threads].sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
  for (const thread of threads) {
    const card = thread.workspaceId ? cards.get(thread.workspaceId) : undefined;
    if (card && !card.lastActivityAt) card.lastActivityAt = thread.updatedAt;
  }
  const recent = threads
    .filter((thread) => inScope(thread.workspaceId) && !shown.has(thread.id))
    .slice(0, recentLimit)
    .map((thread): DashboardItem => ({
      id: thread.id,
      kind: 'thread',
      title: thread.title,
      detail: threadPreview(thread),
      workspaceName: names.get(thread.workspaceId ?? ''),
      provider: thread.provider,
      threadId: thread.id,
    }));

  return {
    attention,
    running,
    recent,
    workspaces: [...cards.values()].sort(
      (a, b) =>
        b.approvals + b.failed - (a.approvals + a.failed) ||
        b.running - a.running ||
        time(b.lastActivityAt) - time(a.lastActivityAt) ||
        a.name.localeCompare(b.name),
    ),
  };
}

function approvalTitle(approval: MobileApprovalRequest): string {
  return approval.kind === 'command' ? 'Command approval' : 'File access';
}

function time(value: string | undefined): number {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}
