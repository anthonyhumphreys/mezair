import type { HandoffRecord, SessionMeshState } from '../../shared/sync-runtime.js';

interface SessionSnapshot {
  ownership: SessionMeshState['ownership'];
  latestId: string | null;
}

/**
 * The ownership mirror retains the source generation after relinquishing.
 * History is available via listMeshHandoffs, but an older successful lookup
 * cannot stand in for the current transfer.
 */
export async function readSessionMeshState(
  sessionId: string,
  readLocal: () => SessionSnapshot,
  getHandoff: (id: string) => Promise<HandoffRecord>,
): Promise<SessionMeshState> {
  const initial = readLocal();
  if (initial.latestId === null) {
    return {
      ownership: initial.ownership,
      handoff: initial.ownership?.state === 'relinquished' ? 'unavailable' : null,
    };
  }

  const record = await getHandoff(initial.latestId).catch(() => null);
  // The session may have moved again during the network round trip.
  const { ownership, latestId } = readLocal();
  if (
    !record ||
    latestId !== initial.latestId ||
    record.id !== latestId ||
    record.sessionId !== sessionId
  ) {
    return { ownership, handoff: 'unavailable' };
  }
  if (
    ownership &&
    (record.sourceGeneration !== ownership.generation ||
      record.sourceEnrollmentId !== ownership.ownerEnrollmentId)
  ) {
    // A device that regained this session can still have its old outgoing journal.
    return { ownership, handoff: ownership.state === 'owned' ? null : 'unavailable' };
  }
  return { ownership, handoff: record };
}
