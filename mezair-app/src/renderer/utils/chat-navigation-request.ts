/** Async navigation may finish after a newer user choice; only its initiating choice may act. */
export function createChatNavigationRequests() {
  let version = 0;
  return {
    invalidate() {
      version += 1;
    },
    begin() {
      const request = ++version;
      return () => version === request;
    },
  };
}

/** Background reconciliation can refresh the selected thread without taking over another history load. */
export function canReloadChatHistory(input: {
  threadId: string;
  activeThreadId: string | undefined;
  version: number;
  currentVersion: number;
  requestedHistory: { threadId: string; loadVersion: number } | null;
}): boolean {
  return (
    input.activeThreadId === input.threadId &&
    input.version === input.currentVersion &&
    (input.requestedHistory?.loadVersion !== input.currentVersion ||
      input.requestedHistory.threadId === input.threadId)
  );
}
