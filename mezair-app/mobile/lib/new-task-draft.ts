import type { ChatSettings } from './chat-options';

export interface NewTaskDraft {
  text: string;
  settings: ChatSettings;
}

let saved: NewTaskDraft = {
  text: '',
  settings: { collaborationMode: 'plan', reasoningEffort: 'medium' },
};

/** Closing the sheet by accident must not lose the instructions or the chosen agent. */
export function loadNewTaskDraft(): NewTaskDraft {
  return saved;
}

export function saveNewTaskDraft(draft: NewTaskDraft): void {
  saved = draft;
}
