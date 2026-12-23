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
