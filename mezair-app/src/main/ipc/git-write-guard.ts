import { assertNoManagedWorkerWrites } from '../services/managed-worker-paths.js';
import {
  listActiveCodexSessions,
  getCodexSessionExecutionPaths,
} from '../services/codex-session.service.js';
import { checkpointPathsOverlap } from '../services/chat-checkpoint.service.js';
import { canonicalCheckpointPath } from '../services/chat-checkpoint-locks.js';

/** Called again under the checkpoint lease, just before changing any files. */
export function assertNoWriter(repoPath: string): void {
  const paths = [canonicalCheckpointPath(repoPath)];
  assertNoManagedWorkerWrites(paths);
  if (
    listActiveCodexSessions().some(
      (session) =>
        (session.status === 'busy' || session.status === 'starting') &&
        checkpointPathsOverlap(paths, getCodexSessionExecutionPaths(session.id)),
    )
  )
    throw new Error('Wait for the active agent in this checkout before changing its files.');
}
