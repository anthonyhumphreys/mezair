export interface ComplianceField {
  key: string;
  label: string;
  type: string;
  guidance: string;
  required: boolean;
  options?: string[];
  condition?: {
    field: string;
    operator: 'equals' | 'not_equals' | 'exists' | 'includes';
    value?: unknown;
  };
}

export interface CompliancePack {
  packId: string;
  name: string;
  version: number;
  revision: number;
  completeness: { percentage: number; complete: number; required: number };
  missingRequirements: Array<{ label: string; sectionKey: string; fieldKey: string }>;
  unresolvedHighRisk: boolean;
  unsupportedClaims: boolean;
  sections: Array<{ key: string; title: string; guidance: string; fields: ComplianceField[] }>;
  reviews: Array<{ section: string; state: string }>;
  values: Record<string, unknown>;
  evidenceIds: string[];
}

export interface ComplianceObservation {
  category: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  title: string;
  summary: string;
  evidenceExcerpt: string;
  sourceLabel: string;
  sourceLocator?: string | null;
  recommendation: string;
}

export type ComplianceFindingStatus = 'open' | 'accepted' | 'dismissed';
export interface ComplianceAudit {
  id: string;
  name: string;
  status: string;
  findingCount: number;
  findings: Array<ComplianceObservation & { id: string; status: ComplianceFindingStatus }>;
}

export interface ComplianceProject {
  id: string;
  name: string;
  purpose: string;
  workspace: string;
  legacy?: boolean;
  readOnly: boolean;
  canReview: boolean;
  packs: CompliancePack[];
  audits: ComplianceAudit[];
  evidence: Array<{ id: string; sourceLabel: string; sourceTimestamp: string; category: string }>;
  /** Main-process only local preference. Never sent to the website. */
  linkedRepoIds?: string[];
}

export interface ComplianceEvidence {
  projectId: string;
  idempotencyKey: string;
  sourceLabel: string;
  fact: string;
}

export interface ComplianceSuggestion {
  sourceLabel: string;
  fact: string;
  repoId: string;
}

export type ComplianceAction = { projectId: string } & (
  | {
      action: 'patch';
      packId: string;
      baseRevision: number;
      patches: Array<{ field: string; value: unknown }>;
      rationale: string;
      evidenceIds: string[];
      idempotencyKey: string;
    }
  | { action: 'review'; packId: string; sectionKey: string; revision: number }
  | { action: 'startAudit'; name: string; sourceLabel: string; idempotencyKey: string }
  | ({ action: 'finding'; auditId: string; idempotencyKey: string } & ComplianceObservation)
  | { action: 'completeAudit'; auditId: string }
  | { action: 'reviewFinding'; auditId: string; findingId: string; status: ComplianceFindingStatus }
  | { action: 'promote'; auditId: string; findingIds: string[] }
);
