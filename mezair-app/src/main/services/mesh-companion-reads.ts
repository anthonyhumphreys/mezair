import { createHash } from 'node:crypto';

function digest(text: string): string {
  return createHash('sha256').update(text).digest('base64url');
}

/**
 * Digests of recent revisions, so a delta can name what the companion already holds.
 * Never keeps content. A miss (host restart, eviction) only costs one full response.
 */
class RecentRevisions<T> {
  private readonly entries = new Map<string, T>();

  get(tag: unknown): T | undefined {
    return typeof tag === 'string' ? this.entries.get(tag) : undefined;
  }

  remember(tag: string, value: T): void {
    this.entries.delete(tag);
    this.entries.set(tag, value);
    if (this.entries.size > 16) this.entries.delete(this.entries.keys().next().value!);
  }
}

/** One digest for a section, or one per item for a list of records. */
type SectionDigests = Record<string, string | string[]>;
const recentSnapshots = new RecentRevisions<SectionDigests>();
const recentHistories = new RecentRevisions<string[]>();

function sectionDigests(content: object): SectionDigests {
  const sections: SectionDigests = {};
  for (const [key, value] of Object.entries(content) as Array<[string, unknown]>) {
    if (value === undefined) continue;
    sections[key] =
      Array.isArray(value) && value.every((item) => typeof item === 'object' && item !== null)
        ? value.map((item) => digest(JSON.stringify(item)))
        : digest(JSON.stringify(value));
  }
  return sections;
}

/** Changed sections in full; changed lists as previous indexes, with new items boxed. */
function snapshotPatch(content: object, previous: SectionDigests, current: SectionDigests) {
  const set: Record<string, unknown> = {};
  const items: Record<string, Array<number | [unknown]>> = {};
  for (const [key, next] of Object.entries(current)) {
    const before = previous[key];
    const value = (content as Record<string, unknown>)[key];
    if (Array.isArray(next) && Array.isArray(before)) {
      if (next.length === before.length && next.every((item, index) => item === before[index]))
        continue;
      const known = new Map(before.map((item, index) => [item, index]));
      items[key] = next.map((item, index) => known.get(item) ?? [(value as unknown[])[index]]);
    } else if (next !== before) {
      set[key] = value;
    }
  }
  return { set, items, drop: Object.keys(previous).filter((key) => !(key in current)) };
}

// Only call after authorization and projection. Older clients always get the original shape.
export function snapshotResponse<T extends { generatedAt: string }>(snapshot: T, request: unknown) {
  if (
    !request ||
    typeof request !== 'object' ||
    !('conditional' in request) ||
    request.conditional !== 1
  )
    return snapshot;
  const { generatedAt, ...content } = snapshot;
  const sections = sectionDigests(content);
  const tag = digest(JSON.stringify(sections));
  const base = 'tag' in request ? request.tag : undefined;
  const delta = 'delta' in request && request.delta === 1;
  const previous = delta ? recentSnapshots.get(base) : undefined;
  if (delta) recentSnapshots.remember(tag, sections);
  if (base === tag) return { unchanged: true, tag, generatedAt };
  return previous
    ? { tag, base, generatedAt, ...snapshotPatch(content, previous, sections) }
    : { ...snapshot, tag };
}

// Leave room for base64 expansion, authenticated envelope and response metadata
// within the 512 KiB socket message limit.
const HISTORY_PAGE_BYTES = 352 * 1024;

/** Conditional read options sent as query parameters by a phone paired over the local network. */
export function conditionalQuery(params: URLSearchParams): Record<string, unknown> {
  const number = (name: string) => (params.has(name) ? Number(params.get(name)) : undefined);
  return {
    conditional: number('conditional'),
    delta: number('delta'),
    pages: number('pages'),
    count: number('count'),
    tag: params.get('tag') ?? undefined,
  };
}

export function historyResponse<T>(
  messages: T[],
  request: Record<string, unknown>,
  pageBytes = HISTORY_PAGE_BYTES,
) {
  if (request.conditional !== 1) return messages;
  // Serialize and hash each message at most once, and only as far as this page needs.
  const digests: string[] = [];
  const sizes: number[] = [];
  const read = (index: number): string => {
    if (digests[index] === undefined) {
      const json = JSON.stringify(messages[index]);
      digests[index] = digest(json);
      sizes[index] = Buffer.byteLength(json);
    }
    return digests[index];
  };
  const revision = (count: number): string => {
    for (let index = 0; index < count; index++) read(index);
    return digest(digests.slice(0, count).join());
  };

  // Recheck the prefix, including edits, deletions, redactions and attachments.
  const count = request.count;
  const known = request.delta === 1 ? recentHistories.get(request.tag) : undefined;
  let keep = 0;
  if (known && known.length === count) {
    // A streaming reply or finished command changes near the end. Keep what precedes it.
    while (keep < known.length && keep < messages.length && read(keep) === known[keep]) keep++;
  } else if (
    typeof count === 'number' &&
    Number.isSafeInteger(count) &&
    count > 0 &&
    count <= messages.length &&
    typeof request.tag === 'string' &&
    request.tag === revision(count)
  ) {
    keep = count;
  }

  let bytes = 2;
  for (let end = keep; end < messages.length; end++) {
    read(end);
    bytes += sizes[end] + 1;
    if (bytes <= pageBytes) continue;
    if (request.pages !== 1 || end === keep) return { tooLarge: true };
    // The next request must prove this exact prefix, even if the chat changed mid-read.
    return { tag: revision(end), keep, messages: messages.slice(keep, end), more: true };
  }
  const tag = revision(messages.length);
  if (request.delta === 1) recentHistories.remember(tag, digests);
  return { tag, keep, messages: messages.slice(keep) };
}
