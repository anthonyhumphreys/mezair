import type { ReasoningEffort } from './types.js';

export interface MuseModel {
  id: string;
  label: string;
  description?: string;
  supportedReasoningEfforts: Exclude<ReasoningEffort, 'persistent'>[];
  defaultReasoningEffort?: Exclude<ReasoningEffort, 'persistent'>;
}

export interface MuseAllowance {
  observedAtMs: number;
  window: { windowDurationMins: number; usedPercent: number; resetsAtMs: number };
  weekly: { usedPercent: number; resetsAtMs: number };
}

/** Deliberately excludes account identity, credential material and host diagnostics. */
export interface MuseCliStatus {
  state:
    | 'missing'
    | 'incompatible'
    | 'signed-out'
    | 'api-key'
    | 'no-subscription'
    | 'unavailable'
    | 'ready';
  version?: string;
  message?: string;
  tierName?: string;
  allowance?: MuseAllowance;
  models: MuseModel[];
}
