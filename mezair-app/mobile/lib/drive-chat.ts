import type { MobileApprovalRequest, MobileOverview } from '../../src/shared/types';
import { askDrive, approveDriveApproval, declineDriveApproval } from './drive-mode-api';
import {
  fetchOverview,
  fetchThreadHistory,
  startWorkflow,
  resolveApproval,
  type CompanionConnection,
} from './mezair-api';

type Workspace = { id: string; name: string };
type Turn = {
  conversationId: string;
  threadId?: string;
  revision: string;
  target: 'conductor' | 'workspace';
  workspaceId?: string;
  message: string;
  history: string[];
};
type Agent = {
  busyFollowUp: boolean;
  message: string;
  workspace: Workspace;
  threadId: string;
  sessionId: string;
};
type Pending = { approval: MobileApprovalRequest; expires: number };
type Conversation = {
  key: string;
  resume?: { workspace: Workspace; threadId: string };
  agent?: Agent;
  pending?: Pending;
};
let current: Conversation | undefined;

function check(signal: AbortSignal) {
  if (signal.aborted) throw new Error('Drive turn cancelled.');
}

function canApprove(item: MobileApprovalRequest) {
  return (
    item.kind === 'command' &&
    !!item.command?.trim() &&
    item.command.length <= 220 &&
    item.policy?.risk === 'low' &&
    item.policy.requiresFullReview === false &&
    item.policy.allowedSurfaces.includes('carplay')
  );
}

function pendingIn(overview: MobileOverview, workspaces: Workspace[], sessionId?: string) {
  return overview.pendingApprovals.filter(
    (item) =>
      (!sessionId || item.sessionId === sessionId) &&
      workspaces.some((w) => w.id === item.workspaceId) &&
      overview.activeSessions.some(
        (session) => session.id === item.sessionId && session.workspaceId === item.workspaceId,
      ),
  );
}

function readBack(state: Conversation, item: MobileApprovalRequest, workspace: Workspace) {
  if (!canApprove(item)) return { answer: 'This request needs review on your Mac.' };
  state.pending = { approval: item, expires: Date.now() + 45000 };
  return {
    answer:
      workspace.name +
      ' wants to run ' +
      item.command +
      '. Say approve once, approve for session, or decline.',
  };
}

async function decide(
  connection: CompanionConnection,
  pending: Pending,
  command: string,
  workspaces: Workspace[],
  signal: AbortSignal,
) {
  const before = pending.approval;
  const overview = await fetchOverview(connection, before.workspaceId);
  check(signal);
  const match = pendingIn(overview, workspaces, before.sessionId).find(
    (item) =>
      item.requestKey === before.requestKey &&
      item.requestId === before.requestId &&
      item.workspaceId === before.workspaceId &&
      item.createdAt === before.createdAt &&
      item.command === before.command &&
      item.repoId === before.repoId &&
      item.cwd === before.cwd,
  );
  if (!match || !canApprove(match) || pending.expires <= Date.now())
    return {
      answer: 'That request changed or expired. Say review approvals to hear the current request.',
    };
  const id = match.sessionId + ':' + match.requestKey;
  if (command === 'decline') {
    await declineDriveApproval(connection, id);
    return { answer: 'Declined.' };
  }
  if (command === 'approve for session' || command === 'approve for the session') {
    await resolveApproval(connection, match, 'acceptForSession');
    return { answer: 'Approved for this session.' };
  }
  await approveDriveApproval(connection, id);
  return { answer: 'Approved once.' };
}

async function follow(
  connection: CompanionConnection,
  state: Conversation,
  agent: Agent,
  signal: AbortSignal,
  wait: boolean,
) {
  const until = Date.now() + (wait ? 12000 : 0);
  do {
    check(signal);
    const overview = await fetchOverview(connection, agent.workspace.id);
    check(signal);
    const approval = pendingIn(overview, [agent.workspace], agent.sessionId)[0];
    if (approval) return readBack(state, approval, agent.workspace);
    const session = overview.activeSessions.find((s) => s.id === agent.sessionId);
    if (session?.status === 'error')
      return { answer: 'The agent hit an error. Check the thread in Mezair.' };
    // A busy provider can append the preceding turn's reply after saving our
    // queued prompt. Its history doesn't establish which turn produced that text.
    if (agent.busyFollowUp && (wait || session?.status !== 'ready')) {
      return {
        answer:
          'Sent your follow-up to ' + agent.workspace.name + '. Say check progress for an update.',
      };
    }
    const messages = await fetchThreadHistory(connection, agent.threadId);
    check(signal);
    // Wait for the host to echo the submitted prompt. Cached history may still
    // end in the previous answer while a follow-up is queued.
    const start = messages.findLastIndex(
      (m) =>
        m.role === 'user' &&
        m.content.trim() === agent.message &&
        (!m.sessionId || m.sessionId === agent.sessionId),
    );
    const fresh = start < 0 ? [] : messages.slice(start + 1);
    const last = fresh.filter((m) => !m.sessionId || m.sessionId === agent.sessionId).at(-1);
    if (
      last?.event?.type === 'turn_outcome' &&
      ['failed', 'interrupted'].includes(last.event.turnOutcome ?? '')
    )
      return { answer: 'The turn stopped. Check the thread in Mezair.' };
    const reply = fresh.findLast((m) => m.role === 'assistant' || m.role === 'user');
    if (
      reply?.role === 'assistant' &&
      (!reply.sessionId || reply.sessionId === agent.sessionId) &&
      reply.content.trim()
    )
      return {
        answer:
          (agent.busyFollowUp ? 'Latest thread update. ' : '') + reply.content.trim().slice(0, 450),
      };
    if (Date.now() >= until) break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  } while (true);
  return { answer: 'Sent to ' + agent.workspace.name + '. Say check progress for an update.' };
}

export function recentVoiceThreads(overview: Pick<MobileOverview, 'threads'>, roster: Workspace[]) {
  return (overview.threads ?? [])
    .filter((t) => !t.external && t.id && roster.some((w) => w.id === t.workspaceId))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

// Only native recognition from this conversation can confirm an action.
// Model replies and transcript history are never parsed as control messages.
export async function voiceTurn(
  connection: CompanionConnection,
  roster: Workspace[],
  turn: Turn,
  signal: AbortSignal,
) {
  check(signal);
  const key = JSON.stringify([
    turn.revision,
    turn.conversationId,
    turn.target,
    turn.workspaceId,
    turn.threadId,
  ]);
  if (current?.key !== key) current = { key };
  const state = current;
  let workspace = roster.find((w) => w.id === turn.workspaceId);
  workspace ??= state.resume?.workspace;
  const allowed = workspace ? [workspace] : roster;
  let message = turn.message.trim();
  const command = message
    .toLowerCase()
    .replace(/[.!?]+$/, '')
    .trim();
  const pending = state.pending;
  state.pending = undefined;
  if (
    ['approve once', 'approve for session', 'approve for the session', 'decline'].includes(
      command,
    ) &&
    pending
  )
    return decide(connection, pending, command, allowed, signal);
  if (pending && ['yes', 'no', 'okay', 'approve', 'approve it', 'allow'].includes(command)) {
    state.pending = pending;
    return { answer: 'Say approve once, approve for session, or decline.' };
  }
  if (
    [
      'review approvals',
      'read approvals',
      'pending approvals',
      'approve',
      'approve it',
      'approve once',
      'approve for session',
      'approve for the session',
      'decline',
    ].includes(command)
  ) {
    const overview = await fetchOverview(connection, workspace?.id);
    check(signal);
    const selectedThread = state.agent?.threadId ?? state.resume?.threadId ?? turn.threadId;
    const list = pendingIn(overview, allowed).filter(
      (item) =>
        !selectedThread ||
        overview.activeSessions.some(
          (session) => session.id === item.sessionId && session.appThreadId === selectedThread,
        ) ||
        overview.threads?.some(
          (t) => t.id === selectedThread && t.activeSessionId === item.sessionId,
        ) ||
        item.sessionId === state.agent?.sessionId,
    );
    const item =
      list.find((a) => a.sessionId === state.agent?.sessionId && canApprove(a)) ??
      list.find(canApprove) ??
      list[0];
    if (!item) return { answer: 'No approvals are waiting here.' };
    return readBack(
      state,
      item,
      allowed.find((w) => w.id === item.workspaceId)!,
    );
  }
  const resume =
    /^resume (?:my |the )?(?:last|latest|most recent) (?:conversation|thread|chat)(?: in (.+))?$/.exec(
      command,
    );
  const named = /^resume (?:the )?(?:thread|conversation|chat) (.+)$/.exec(command);
  if (resume || named) {
    const matches = resume?.[1]
      ? allowed.filter((w) => w.name.trim().toLowerCase() === resume[1])
      : allowed;
    if (resume?.[1] && matches.length !== 1) return { answer: 'Choose one workspace to resume.' };
    const overview = await fetchOverview(
      connection,
      matches.length === 1 ? matches[0].id : undefined,
    );
    check(signal);
    const recent = recentVoiceThreads(overview, matches);
    const normalize = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
    const title = named && normalize(named[1]);
    let candidates = named ? recent.filter((t) => title && normalize(t.title) === title) : recent;
    if (title && !candidates.length && /^(called|named) /.test(title)) {
      const shortTitle = title.replace(/^(called|named) /, '');
      candidates = recent.filter((t) => normalize(t.title) === shortTitle);
    }
    if (named && candidates.length !== 1)
      return { answer: 'I couldn’t match one title. Choose a thread from Continue conversation.' };
    const thread = candidates[0];
    if (!thread) return { answer: 'No recent conversation available.' };
    state.resume = {
      workspace: matches.find((w) => w.id === thread.workspaceId)!,
      threadId: thread.id,
    };
    state.agent = undefined;
    return { answer: 'Resuming ' + thread.title.slice(0, 100) + '. What would you like to do?' };
  }
  if (command === 'check progress' && !state.agent && (state.resume || turn.threadId)) {
    const id = state.resume?.threadId ?? turn.threadId;
    const overview = await fetchOverview(connection, workspace?.id);
    check(signal);
    const thread = recentVoiceThreads(overview, allowed).find((t) => t.id === id);
    return { answer: thread?.preview?.slice(0, 450) || 'No update available.' };
  }
  if (command === 'check progress') {
    if (!state.agent) return { answer: 'No task in this voice conversation yet.' };
    return follow(connection, state, state.agent, signal, false);
  }
  if (turn.target === 'conductor' && !state.resume) {
    const delegation = /^ask (.+?) to (.+)$/i.exec(message);
    if (!delegation)
      return askDrive(connection, { target: 'conductor', message, history: turn.history }, signal);
    const matches = roster.filter(
      (w) => w.name.trim().toLowerCase() === delegation[1].trim().toLowerCase(),
    );
    if (matches.length !== 1)
      return { answer: 'I couldn’t match one workspace. Tap the workspace to start your task.' };
    workspace = matches[0];
    message = delegation[2];
  }
  if (!workspace) throw new Error('Missing workspace.');
  const previous = state.agent?.workspace.id === workspace.id ? state.agent : undefined;
  const overview = await fetchOverview(connection, workspace.id);
  check(signal);
  const detail = overview.activeWorkspace;
  if (detail?.id !== workspace.id || !detail.repos.length)
    return { answer: 'That workspace is unavailable. Check your Mac.' };
  const threadId = previous?.threadId ?? state.resume?.threadId ?? turn.threadId;
  if (
    !previous &&
    threadId &&
    !recentVoiceThreads(overview, [workspace]).some((t) => t.id === threadId)
  )
    return { answer: 'That thread is unavailable. Choose another conversation.' };
  const input = threadId ? { threadId } : { repoIds: detail.repos.map((repo) => repo.id) };
  const result = await startWorkflow(connection, { ...input, workspaceId: workspace.id, message });
  check(signal);
  if (result.thread.workspaceId !== workspace.id || (threadId && threadId !== result.thread.id))
    throw new Error('Unexpected voice thread.');
  const busyFollowUp =
    !!threadId &&
    overview.activeSessions.some(
      (session) =>
        (session.id === previous?.sessionId || session.appThreadId === threadId) &&
        (session.status === 'busy' || session.status === 'starting'),
    );
  state.agent = {
    busyFollowUp,
    message,
    workspace,
    threadId: result.thread.id,
    sessionId: result.session.id,
  };
  try {
    return await follow(connection, state, state.agent, signal, true);
  } catch {
    check(signal);
    // Submission was acknowledged. A failed progress read must not invite a duplicate send.
    return { answer: 'Sent to ' + workspace.name + '. Say check progress for an update.' };
  }
}
