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

export function historyResponse<T>(messages: T[], request: Record<string, unknown>) {
  if (request.conditional !== 1) return messages;
  const tag = revision(messages);
  const count = request.count;
  // Recheck the complete prefix, including edits, deletions, redactions and attachments.
  const keep =
    typeof count === 'number' &&
    Number.isSafeInteger(count) &&
    count > 0 &&
    count <= messages.length &&
    typeof request.tag === 'string' &&
    request.tag === (count === messages.length ? tag : revision(messages.slice(0, count)))
      ? count
      : 0;
  return { tag, keep, messages: messages.slice(keep) };
}
