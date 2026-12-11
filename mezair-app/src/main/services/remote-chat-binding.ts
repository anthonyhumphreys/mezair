import { getDb } from '../db/database.js';

// This local routing question must work even before Sync starts or after logout.
// Do not return any details about a different account's remote sessions.
export function hasRemoteChatBinding(
  workspaceId: string,
  threadId?: string,
  sessionId?: string,
): boolean {
  if (!threadId && !sessionId) return false;
  return Boolean(
    getDb()
      .prepare(
        `SELECT 1 FROM remote_chats
         WHERE workspace_id = ?
           AND (source_session_id = ? OR json_extract(record_json, '$.sourceThreadId') = ?)
         LIMIT 1`,
      )
      .get(workspaceId, sessionId ?? null, threadId ?? null),
  );
}
