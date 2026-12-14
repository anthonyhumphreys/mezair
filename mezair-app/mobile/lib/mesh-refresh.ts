// Poll ticks can be skipped during a read. Live invalidations need one trailing
// read, even if they arrived while a slow response was on its way.
export function createRefreshQueue(read: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let dirty = false;
  let disposed = false;
  async function refresh(poll = false) {
    if (disposed || (poll && running)) return;
    clearTimeout(timer);
    timer = undefined;
    if (running) {
      dirty = true;
      return;
    }
    running = true;
    try {
      do {
        dirty = false;
        await read();
      } while (dirty && !disposed);
    } finally {
      running = false;
    }
  }
  return {
    refresh,
    // Sample continuous activity without postponing lifecycle or resnapshot events.
    activity: () => {
      if (!disposed && timer === undefined) timer = setTimeout(() => void refresh(), 250);
    },
    dispose: () => {
      clearTimeout(timer);
      disposed = true;
    },
  };
}

type Thread = { id: string; activeSessionId?: string | null };

export function sessionEnded(
  threadId: string | null,
  previous: Thread[] | undefined,
  next: Thread[],
) {
  if (!threadId) return false;
  const active = previous?.find((thread) => thread.id === threadId)?.activeSessionId;
  return Boolean(active && !next.find((thread) => thread.id === threadId)?.activeSessionId);
}
