import { createHash } from 'node:crypto';

function revision(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url');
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
  const tag = revision(content);
  return 'tag' in request && request.tag === tag
    ? { unchanged: true, tag, generatedAt }
    : { ...snapshot, tag };
}

// Leave room for base64 expansion, authenticated envelope and response metadata
// within the 512 KiB socket message limit.
const HISTORY_PAGE_BYTES = 352 * 1024;

export function historyResponse<T>(messages: T[], request: Record<string, unknown>) {
  if (request.conditional !== 1) return messages;
  // Intermediate pages only return a prefix tag. Avoid serializing the entire
  // remaining conversation until a full revision is actually needed.
  const count = request.count;
  const tag = count === messages.length ? revision(messages) : undefined;
  // Recheck the complete prefix, including edits, deletions, redactions and attachments.
  const keep =
    typeof count === 'number' &&
    Number.isSafeInteger(count) &&
    count > 0 &&
    count <= messages.length &&
    typeof request.tag === 'string' &&
    request.tag === (tag ?? revision(messages.slice(0, count)))
      ? count
      : 0;
  let bytes = 2;
  for (let end = keep; end < messages.length; end++) {
    bytes += Buffer.byteLength(JSON.stringify(messages[end])) + 1;
    if (bytes <= HISTORY_PAGE_BYTES) continue;
    if (request.pages !== 1 || end === keep) return { tooLarge: true };
    // The next request must prove this exact prefix, even if the chat changed mid-read.
    return {
      tag: revision(messages.slice(0, end)),
      keep,
      messages: messages.slice(keep, end),
      more: true,
    };
  }
  return { tag: tag ?? revision(messages), keep, messages: messages.slice(keep) };
}
