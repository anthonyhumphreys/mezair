import type { ChatAttachmentInput } from '../../src/shared/types';
import type { ChatSettings } from './chat-options';

export interface NewTaskDraft {
  text: string;
  images: ChatAttachmentInput[];
  settings: ChatSettings;
}

const emptyDraft = (): NewTaskDraft => ({
  images: [],
  text: '',
  settings: { collaborationMode: 'default' },
});

let saved = emptyDraft();

export function clearNewTaskDraft() {
  saved = emptyDraft();
}

/** Closing the sheet by accident must not lose the instructions or the chosen agent. */
export function loadNewTaskDraft(): NewTaskDraft {
  return saved;
}

export function saveNewTaskDraft(draft: NewTaskDraft): void {
  saved = draft;
}
