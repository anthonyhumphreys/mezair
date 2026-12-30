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
  reasoningEffort?: ReasoningEffort;
}

/** These agents cannot enforce a read-only Plan turn. Keep an existing Plan until the user chooses Build. */
export function requiresBuild(provider?: AgentProvider) {
  return provider === 'muse' || provider === 'agy';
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
    (wanted ? undefined : providers.find((provider) => provider.available))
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
    reasoningEffort:
      choices.reasoningEffort ??
      (!choices.provider || choices.provider === thread?.provider
        ? thread?.reasoningEffort
        : undefined),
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
    model: switched || modelChanged ? next.model : choices.model,
    reasoningEffort:
      switched || modelChanged || next.reasoningEffort !== shown.reasoningEffort
        ? next.reasoningEffort
        : choices.reasoningEffort,
    collaborationMode: next.collaborationMode,
  };
}

/** A model belongs to one provider, so choosing another provider clears it. */
export function chooseProvider(settings: ChatSettings, provider: AgentProvider): ChatSettings {
  if (settings.provider === provider) return settings;
  return { ...settings, provider, model: undefined, reasoningEffort: undefined };
}

/** A saved draft or open thread can outlive the host's model catalogue. */
export function selectedModel(settings: ChatSettings, provider?: MobileProviderOption) {
  return provider?.available && provider.models.some(({ id }) => id === settings.model)
    ? settings.model
    : undefined;
}

// A failed Antigravity CLI probe may temporarily leave only Auto in the list.
// Preserve the choice on screen and ask before changing the outgoing model.
export function missingAntigravityModel(settings: ChatSettings, provider?: MobileProviderOption) {
  return provider?.id === 'agy' && settings.model && !selectedModel(settings, provider)
    ? settings.model
    : undefined;
}

// A refreshed catalogue can retire a draft's choice. A running thread owns its selection.
export function settingsForStart(
  settings: ChatSettings,
  provider?: MobileProviderOption,
): ChatSettings {
  if (provider?.id === 'agy') return settings;
  return settings.model && provider?.available && !selectedModel(settings, provider)
    ? { ...settings, model: undefined, reasoningEffort: undefined }
    : settings;
}

// The sheet and the outgoing request must agree even if discovery changed mid-draft.
export function chatReasoning(settings: ChatSettings, provider?: MobileProviderOption) {
  // An existing unlisted thread must not inherit a different model's controls.
  if (settings.model && !selectedModel(settings, provider))
    return { efforts: [], selected: undefined };
  const id = settings.model ?? provider?.defaultModel;
  const model = provider?.models.find((m) => m.id === id);
  const efforts = provider?.available
    ? (model?.supportedReasoningEfforts ?? provider.reasoningEfforts)
    : [];
  const selected =
    [
      settings.reasoningEffort ?? provider?.defaultReasoningEffort,
      model?.defaultReasoningEffort,
      'medium' as const,
    ].find((level) => level !== undefined && efforts.includes(level)) ?? efforts[0];
  return { efforts, selected };
}

/** What to send: hosts without a provider list keep the original request shape. */
export function chatRequestOptions(
  settings: ChatSettings,
  provider: MobileProviderOption | undefined,
  context: 'start' | 'thread' = 'start',
): Partial<ChatSettings> {
  if (context === 'start') settings = settingsForStart(settings, provider);
  const { collaborationMode, reasoningEffort } = settings;
  if (!provider) {
    if (requiresBuild(settings.provider))
      throw new Error('This computer has not offered that agent. Refresh or choose another agent.');
    return { collaborationMode, reasoningEffort };
  }
  if (requiresBuild(provider.id) && collaborationMode === 'plan')
    throw new Error(
      `${provider.label} supports Build only. Select Build or choose a different agent.`,
    );
  if (missingAntigravityModel(settings, provider))
    throw new Error('That Antigravity model is unavailable. Refresh or choose another model.');
  // A legacy host may omit an active thread's model. Don't silently switch it.
  if (context === 'thread' && !settings.model && !settings.reasoningEffort)
    return { provider: provider.id, collaborationMode };
  const model =
    selectedModel(settings, provider) ??
    (context === 'start' &&
    !settings.model &&
    provider.available &&
    provider.models.some((m) => m.id === provider.defaultModel)
      ? provider.defaultModel
      : undefined);
  const { selected } = chatReasoning(settings, provider);
  return {
    provider: provider.id,
    collaborationMode,
    ...(selected ? { reasoningEffort: selected } : {}),
    ...(model ? { model } : {}),
  };
}

export type ChatRequestOptions = ReturnType<typeof chatRequestOptions>;

/** A filtered catalogue only blocks new tasks and handoffs, never the thread's own agent. */
export function canSendToThread(target: MobileProviderOption | undefined, owner?: AgentProvider) {
  return Boolean(target?.available || (target?.existingThreadsOnly && target.id === owner));
}

export type SendRoute = 'message' | 'continue' | 'new-thread';

/**
 * Live agent and same provider: message it. Otherwise continue the thread in place,
 * which older hosts cannot do, so they still get a new thread.
 */
export function sendRoute(input: {
  activeSessionId?: string;
  restartForAccess?: boolean;
  threadProvider?: AgentProvider;
  provider?: MobileProviderOption;
}): SendRoute {
  const sameProvider =
    !input.provider || !input.threadProvider || input.provider.id === input.threadProvider;
  if (input.restartForAccess) return 'continue';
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
