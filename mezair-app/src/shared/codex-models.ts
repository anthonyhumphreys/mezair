import type { AgentProvider, CodexDetectedModel, ReasoningEffort } from './types.js';

export type CodexModelTier = 'power' | 'balanced' | 'fast' | 'previous' | 'preview';

export interface CodexModelOption {
  id: string;
  label: string;
  tier: CodexModelTier;
  description: string;
  preview?: boolean;
  supportedReasoningEfforts: ReasoningEffort[];
  defaultReasoningEffort: ReasoningEffort;
}

export const DEFAULT_CODEX_MODEL = 'gpt-6.3-astra';
export const DEFAULT_CODEX_REASONING_EFFORT: ReasoningEffort = 'medium';

export const REASONING_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
] as const;

// Persistent requires an explicit capability from the selected model's catalog.
export const CODEX_REASONING_EFFORTS: ReasoningEffort[] = REASONING_EFFORTS.filter(
  (effort) => effort !== 'persistent',
);

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return REASONING_EFFORTS.some((effort) => effort === value);
}

export function modelReasoningOptions(
  supported: unknown[],
  preferred?: unknown,
): Pick<CodexModelOption, 'defaultReasoningEffort' | 'supportedReasoningEfforts'> {
  const efforts = [...new Set(supported.filter(isReasoningEffort))];
  const fallback = efforts.includes(DEFAULT_CODEX_REASONING_EFFORT)
    ? DEFAULT_CODEX_REASONING_EFFORT
    : (efforts[0] ?? DEFAULT_CODEX_REASONING_EFFORT);
  return {
    supportedReasoningEfforts: efforts,
    defaultReasoningEffort:
      isReasoningEffort(preferred) && efforts.includes(preferred) ? preferred : fallback,
  };
}

// Used before discovery and by older companions' hosts that only list model IDs.
// Live per-model metadata (including an explicit empty list) always wins.
const standardEfforts: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

export const CODEX_MODEL_OPTIONS: CodexModelOption[] = [
  {
    id: DEFAULT_CODEX_MODEL,
    label: 'GPT-6.3 Astra',
    tier: 'power',
    description: 'Default Codex model.',
    supportedReasoningEfforts: [...standardEfforts, 'persistent'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gpt-6.2-sol',
    label: 'GPT-6.2 Sol',
    tier: 'balanced',
    description: 'Codex Sol with adjustable reasoning.',
    supportedReasoningEfforts: standardEfforts,
    defaultReasoningEffort: 'low',
  },
  {
    id: 'gpt-6.1-terra',
    label: 'GPT-6.1 Terra',
    tier: 'fast',
    description: 'Codex Terra with adjustable reasoning.',
    supportedReasoningEfforts: standardEfforts,
    defaultReasoningEffort: 'low',
  },
];

// Older hosts report IDs without capabilities. These are not additional picker entries.
export function legacyCodexReasoning(id: string) {
  const known = getCodexModelOption(id);
  if (known) return known;
  if (id === 'gpt-6-luna') return modelReasoningOptions(standardEfforts.slice(0, -1));
  if (id === 'gpt-6-sol' || id === 'gpt-6-astra') return modelReasoningOptions(standardEfforts);
  if (id === 'gpt-6.2-astra' || id === 'gpt-6.1-sol')
    return modelReasoningOptions(standardEfforts, 'low');
  return undefined;
}

/** Direct API providers reuse Codex discovery, but do not inherit its Persistent mode. */
export function providerReasoning(
  provider: AgentProvider,
  model: Pick<CodexDetectedModel, 'supportedReasoningEfforts' | 'defaultReasoningEffort'>,
) {
  const levels = model.supportedReasoningEfforts ?? [];
  return modelReasoningOptions(
    provider === 'openai' || provider === 'azure'
      ? levels.filter((level) => level !== 'persistent')
      : levels,
    model.defaultReasoningEffort,
  );
}

export const NO_CODEX_MODELS =
  'No current Codex models are available. Refresh models on your computer.';

export function retiredCodexModel(id: string): boolean {
  return /^(?:gpt-5(?:[.x-]|$)|codex-auto-review$|gpt-reserve$)/i.test(id.trim());
}

export function visibleCodexModels<T extends { id: string; hidden?: boolean }>(models: T[]): T[] {
  return models
    .filter((m) => !m.hidden && !retiredCodexModel(m.id))
    .sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }));
}

/** Use a listed model for new Codex chats, without rewriting a thread's saved selection. */
export function codexChatDefault(
  configured: string,
  models?: { id: string; hidden?: boolean }[],
): string {
  const preferred = !configured || retiredCodexModel(configured) ? DEFAULT_CODEX_MODEL : configured;
  if (!models?.length) return preferred;
  const visible = visibleCodexModels(models);
  return (
    visible.find((m) => m.id === preferred)?.id ??
    visible.find((m) => m.id === DEFAULT_CODEX_MODEL)?.id ??
    visible[0]?.id ??
    ''
  );
}

export function getCodexModelOption(modelId: string | null | undefined): CodexModelOption | null {
  return CODEX_MODEL_OPTIONS.find((option) => option.id === modelId) ?? null;
}

export function getCodexModelReasoningOptions(
  modelId: string | null | undefined,
  detectedModels?: CodexDetectedModel[],
): Pick<CodexModelOption, 'defaultReasoningEffort' | 'supportedReasoningEfforts'> {
  const detectedModel = detectedModels?.find((model) => model.id === modelId && !model.hidden);
  if (detectedModel) {
    return modelReasoningOptions(
      detectedModel.supportedReasoningEfforts,
      detectedModel.defaultReasoningEffort,
    );
  }

  const documentedModel = getCodexModelOption(modelId);
  return {
    defaultReasoningEffort:
      documentedModel?.defaultReasoningEffort ?? DEFAULT_CODEX_REASONING_EFFORT,
    supportedReasoningEfforts:
      documentedModel?.supportedReasoningEfforts ?? CODEX_REASONING_EFFORTS,
  };
}

export function resolveCodexReasoningEffort(
  modelId: string | null | undefined,
  effort: string | null | undefined,
  detectedModels?: CodexDetectedModel[],
): ReasoningEffort {
  return resolveModelReasoningEffort(
    getCodexModelReasoningOptions(modelId, detectedModels),
    effort,
  );
}

export function resolveModelReasoningEffort(
  model: Pick<CodexModelOption, 'defaultReasoningEffort' | 'supportedReasoningEfforts'> | undefined,
  effort: string | null | undefined,
): ReasoningEffort {
  return isReasoningEffort(effort) && model?.supportedReasoningEfforts.includes(effort)
    ? effort
    : (model?.defaultReasoningEffort ?? DEFAULT_CODEX_REASONING_EFFORT);
}

export function normaliseCodexModel(modelId: string | null | undefined): string {
  const trimmed = modelId?.trim();
  return trimmed || DEFAULT_CODEX_MODEL;
}

export function normaliseReasoningEffort(
  effort: string | null | undefined,
  fallback: ReasoningEffort = DEFAULT_CODEX_REASONING_EFFORT,
): ReasoningEffort {
  return isReasoningEffort(effort) ? effort : fallback;
}
