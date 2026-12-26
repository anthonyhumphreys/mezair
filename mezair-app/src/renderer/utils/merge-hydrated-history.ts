import type { ChatEntry } from '../contexts/ChatContext';

function identity(entry: ChatEntry): string | undefined {
  if (entry.kind === 'thinking' && entry.historyEndId) return `thinking:${entry.historyEndId}`;
  if ('id' in entry && entry.id) return `${entry.kind}:${entry.id}`;
  if (entry.kind === 'event') {
    const event = entry.event;
    const id =
      event.itemId ?? event.subagent?.id ?? event.agentUIIntent?.id ?? event.approvalRequestId;
    if (id !== undefined) return `${event.type}:${event.sessionId ?? ''}:${id}`;
  }
  return entry.historyId;
}

/** Preserve stored order and keep saved rows first on timestamp ties. */
export function mergeUnsavedRows(saved: ChatEntry[], fresh: ChatEntry[]): ChatEntry[] {
  if (!fresh.length) return saved;
  const result: ChatEntry[] = [];
  let cursor = 0;
  for (const row of fresh) {
    const at = row.timestamp ? Date.parse(row.timestamp) : NaN;
    while (cursor < saved.length) {
      const timestamp = saved[cursor].timestamp;
      if (timestamp && Date.parse(timestamp) > at) break;
      result.push(saved[cursor++]);
    }
    result.push(row);
  }
  return result.concat(saved.slice(cursor));
}

/** Re-hydration may resolve earlier requests. Keep live edits/removals and insert new live rows. */
export function mergeHydratedHistory(
  hydrated: ChatEntry[],
  baseline: ChatEntry[],
  current: ChatEntry[],
): ChatEntry[] {
  const old = new Map(baseline.map((entry) => [identity(entry), entry]));
  const live = new Map(current.map((entry) => [identity(entry), entry]));
  const result = hydrated.flatMap((entry) => {
    const key = identity(entry);
    if (!key || !old.has(key)) return [entry];
    const latest = live.get(key);
    if (!latest) return [];
    const previous = old.get(key)!;
    if (latest === previous) return [entry];
    if (
      entry.kind === 'thinking' &&
      previous.kind === 'thinking' &&
      latest.kind === 'thinking' &&
      latest.content.startsWith(previous.content) &&
      entry.content.endsWith(previous.content)
    ) {
      return [{ ...entry, content: entry.content + latest.content.slice(previous.content.length) }];
    }
    return [latest];
  });
  const included = new Set(result.map(identity).filter(Boolean));
  const fresh: ChatEntry[] = [];
  for (const entry of current) {
    const key = identity(entry);
    if ((key && old.has(key)) || (key && included.has(key))) continue;
    fresh.push(entry);
    if (key) included.add(key);
  }
  return mergeUnsavedRows(result, fresh);
}
