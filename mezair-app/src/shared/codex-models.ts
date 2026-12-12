import type { CodexDetectedModel, ReasoningEffort } from './types.js';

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

export const DEFAULT_CODEX_MODEL = 'gpt-5.6-sol';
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

export const CODEX_MODEL_OPTIONS: CodexModelOption[] = [
  {
    id: 'gpt-5.6-sol',
    label: '5.6 Sol',
    tier: 'power',
    description: 'Flagship model for complex coding, computer use, research, and security work.',
    supportedReasoningEfforts: CODEX_REASONING_EFFORTS,
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gpt-5.6-terra',
    label: '5.6 Terra',
    tier: 'balanced',
    description: 'Everyday Codex work with strong reasoning and lower cost than Sol.',
    supportedReasoningEfforts: CODEX_REASONING_EFFORTS,
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gpt-5.6-luna',
    label: '5.6 Luna',
    tier: 'fast',
    description: 'Fast, lower-cost model for lighter coding and high-volume tasks.',
    supportedReasoningEfforts: CODEX_REASONING_EFFORTS,
    defaultReasoningEffort: 'low',
  },
  {
    id: 'gpt-5.5',
    label: '5.5',
    tier: 'previous',
    description: 'Previous frontier model for coding, research, and computer-use workflows.',
    supportedReasoningEfforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gpt-5.3-codex-spark',
    label: '5.3 Codex Spark',
    tier: 'preview',
    description: 'Text-only preview model for near-instant coding iteration.',
    preview: true,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'low',
  },
];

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
