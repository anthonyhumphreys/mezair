export interface ComplianceProject {
  id: string;
  name: string;
  purpose: string;
  workspace: string;
  packs: Array<{
    packId: string;
    name: string;
    revision: number;
    completeness: { percentage: number };
    missingRequirements: Array<{ label: string }>;
    unresolvedHighRisk: boolean;
    unsupportedClaims: boolean;
  }>;
}

export interface ComplianceEvidence {
  projectId: string;
  idempotencyKey: string;
  sourceLabel: string;
  fact: string;
}
