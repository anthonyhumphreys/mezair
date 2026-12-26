import { app } from 'electron';
import { hasPendingSessionStarts } from './codex-session.service.js';
import { hasActiveExternalAgentRuns } from './ag-ui-chat.service.js';
import type { CodexSession } from '../../shared/types.js';

type ChatState = Pick<CodexSession, 'status' | 'queuedSendCount'>;
let pending = false;

function idle(sessions: ChatState[]): boolean {
  return (
    !hasPendingSessionStarts() &&
    !hasActiveExternalAgentRuns() &&
    sessions.every((session) => session.status === 'ready' && !session.queuedSendCount)
  );
}

export function canRestart(sessions: ChatState[]): boolean {
  return !pending && idle(sessions);
}

export function cancelIfChatStarted(sessions: ChatState[]): boolean {
  if (!pending || idle(sessions)) return false;
  cancelDesktopRestart();
  return true;
}

function relaunch() {
  // Never replay the original deep link or launch arguments.
  app.relaunch({ args: [] });
}

export function cancelDesktopRestart(): void {
  if (!pending) return;
  pending = false;
  app.removeListener('quit', relaunch);
}

/** Recheck at click time. Only relaunch after all windows have accepted quitting. */
export function restartDesktop(sessions: ChatState[]): void {
  if (!canRestart(sessions)) return;
  pending = true;
  app.once('quit', relaunch);
  app.quit();
}
