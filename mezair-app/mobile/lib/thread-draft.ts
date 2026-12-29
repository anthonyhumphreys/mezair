import type {
  ChatAttachmentInput,
  MobileCompanionFileMentionReference,
} from '../../src/shared/types';

export interface ComposerAttachment extends ChatAttachmentInput {
  fileMention?: MobileCompanionFileMentionReference;
}

interface Draft {
  text: string;
  attachments: ComposerAttachment[];
}

// Keep unsent input in memory, scoped to the original computer and thread.
const drafts = new Map<string, Draft>();
const emptyComposers = new Map<string, (draft: Draft) => void>();

export function threadDraft(key: string) {
  return drafts.get(key);
}

export function trackThreadDraft(key: string, draft: Draft, fill: (draft: Draft) => void) {
  if (draft.text || draft.attachments.length) {
    drafts.set(key, draft);
    return;
  }
  drafts.delete(key);
  emptyComposers.set(key, fill);
  return () => {
    if (emptyComposers.get(key) === fill) emptyComposers.delete(key);
  };
}

/** Navigation can unmount or replace the original composer while the host prepares a prompt. */
export function restoreThreadDraft(key: string, draft: Draft): boolean {
  if (drafts.has(key)) return false;
  drafts.set(key, draft);
  emptyComposers.get(key)?.(draft);
  return true;
}
