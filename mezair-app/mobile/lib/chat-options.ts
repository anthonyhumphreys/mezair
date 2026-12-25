import type {
  AgentProvider,
  ChatCollaborationMode,
  MobileProviderOption,
  ReasoningEffort,
} from '../../src/shared/types';

export interface ChatSettings {
  /** Unset means the thread's own provider, or the host default for a new task. */
  provider?: AgentProvider;
  model?: string;
  collaborationMode: ChatCollaborationMode;
  reasoningEffort: ReasoningEffort;
}

/** The provider these settings will use. Undefined when the host does not report any. */
export function effectiveProvider(
  settings: ChatSettings,
  providers: MobileProviderOption[] | undefined,
  fallback: AgentProvider | undefined,
): MobileProviderOption | undefined {
  if (!providers?.length) return undefined;
  const wanted = settings.provider ?? fallback;
  return (
    providers.find((provider) => provider.id === wanted) ??
    (settings.provider ? undefined : providers.find((provider) => provider.available))
  );
}

/** Choices made on this screen. Anything unset follows the thread, so Desktop changes show up. */
export type ThreadChoices = Partial<ChatSettings> & Pick<ChatSettings, 'collaborationMode'>;

interface ThreadModel {
  provider?: AgentProvider;
  model?: string;
  reasoningEffort?: ReasoningEffort;
}

/** The thread's model, while it stays with the provider that model belongs to. */
export function threadModel(
  choices: Pick<ChatSettings, 'provider'>,
  thread: ThreadModel | undefined,
): string | undefined {
  return !choices.provider || choices.provider === thread?.provider ? thread?.model : undefined;
}

export function threadSettings(
  choices: ThreadChoices,
  thread: ThreadModel | undefined,
): ChatSettings {
  return {
    provider: choices.provider,
    model: choices.model ?? threadModel(choices, thread),
    collaborationMode: choices.collaborationMode,
    reasoningEffort: choices.reasoningEffort ?? thread?.reasoningEffort ?? 'medium',
  };
}

/**
 * The thread's saved model or effort changed, because a send was saved or Desktop chose again.
 * Drop the choice here so it cannot overwrite the newer one. Older hosts do not report either.
 */
export function followThread(choices: ThreadChoices, thread: ThreadModel): ThreadChoices {
  const reported = thread.model !== undefined || thread.reasoningEffort !== undefined;
  const handingOff = choices.provider !== undefined && choices.provider !== thread.provider;
  if (!reported || handingOff) return choices;
  return { ...choices, model: undefined, reasoningEffort: undefined };
}

/** Keep only what the user changed, so switching to Plan does not also pin the model. */
export function changedChoices(
  choices: ThreadChoices,
  shown: ChatSettings,
  next: ChatSettings,
): ThreadChoices {
  const switched = next.provider !== undefined && next.provider !== shown.provider;
  const modelChanged = next.model !== shown.model;
  return {
    provider: switched ? next.provider : choices.provider,
    model: modelChanged ? next.model : choices.model,
    reasoningEffort:
      next.reasoningEffort !== shown.reasoningEffort
        ? next.reasoningEffort
        : choices.reasoningEffort,
    collaborationMode: next.collaborationMode,
  };
}

/** A model belongs to one provider, so choosing another provider clears it. */
export function chooseProvider(settings: ChatSettings, provider: AgentProvider): ChatSettings {
  if (settings.provider === provider) return settings;
  return { ...settings, provider, model: undefined };
}

/** A saved draft or open thread can outlive the host's model catalogue. */
export function selectedModel(settings: ChatSettings, provider?: MobileProviderOption) {
  return provider?.available && provider.models.some(({ id }) => id === settings.model)
    ? settings.model
    : undefined;
}

/** What to send: hosts without a provider list keep the original request shape. */
export function chatRequestOptions(
  settings: ChatSettings,
  provider: MobileProviderOption | undefined,
): Partial<ChatSettings> {
  const { collaborationMode, reasoningEffort } = settings;
  if (!provider) return { collaborationMode, reasoningEffort };
  const model = selectedModel(settings, provider);
  return {
    provider: provider.id,
    collaborationMode,
    ...(provider.reasoningEfforts.length ? { reasoningEffort } : {}),
    ...(model ? { model } : {}),
  };
}

export type ChatRequestOptions = ReturnType<typeof chatRequestOptions>;

export type SendRoute = 'message' | 'continue' | 'new-thread';

/**
 * Live agent and same provider: message it. Otherwise continue the thread in place,
 * which older hosts cannot do, so they still get a new thread.
 */
export function sendRoute(input: {
  activeSessionId?: string;
  threadProvider?: AgentProvider;
  provider?: MobileProviderOption;
}): SendRoute {
  const sameProvider =
    !input.provider || !input.threadProvider || input.provider.id === input.threadProvider;
  if (input.activeSessionId && sameProvider) return 'message';
  return input.provider ? 'continue' : 'new-thread';
}

/** Repositories to run in. `off` applies only to the workspace it was chosen for. */
export function selectedRepoIds(
  repos: { id: string }[],
  workspaceId: string | undefined,
  off: { workspaceId?: string; ids: string[] },
): string[] {
  const excluded = off.workspaceId === workspaceId ? off.ids : [];
  return repos.map((repo) => repo.id).filter((id) => !excluded.includes(id));
}
