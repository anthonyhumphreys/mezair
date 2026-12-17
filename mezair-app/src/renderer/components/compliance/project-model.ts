import type {
  ComplianceField,
  ComplianceProject,
  ComplianceAction,
} from '../../../shared/compliance-project';
export type ProjectTask = (
  job: () => Promise<void>,
  success?: string,
  reload?: boolean,
) => Promise<boolean>;
export interface ProjectProps {
  workspaceId: string;
  project: ComplianceProject;
  run: ProjectTask;
  perform: (input: ComplianceAction, success: string) => Promise<boolean>;
  busy: boolean;
}

export const inputStyle =
  'w-full min-w-0 rounded-lg border border-border bg-bg-primary px-3 py-2 text-sm font-normal text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none disabled:opacity-75';
export const caption = 'text-xs leading-5 text-text-tertiary';
export const labelStyle = 'grid min-w-0 gap-1.5 text-sm font-medium text-text-primary';
export const sectionStyle = 'rounded-xl border border-border bg-bg-secondary/30 p-5';

export function showField(field: ComplianceField, values: Record<string, unknown>) {
  const when = field.condition;
  if (!when) return true;
  const actual = values[when.field];
  switch (when.operator) {
    case 'exists':
      return actual !== undefined && actual !== null && actual !== '';
    case 'equals':
      return actual === when.value;
    case 'not_equals':
      return actual !== when.value;
    case 'includes':
      return Array.isArray(actual) && actual.includes(when.value);
  }
}

export function auditPrompt(repoId: string, auditId: string) {
  return [
    'Review only the repository with ID ' +
      repoId +
      ' for the running Mezair Compliance audit ' +
      auditId +
      '.',
    'First use compliance_status to check scope and identify missing requirements. If the repository or audit is unavailable, stop and tell me.',
    'Use read-only inspection. Summarise supported findings with file and line references. Use compliance_record_finding for each material finding and wait for my approval.',
    'Keep source code, secrets and transcripts out of all submissions. Leave the audit open for my review.',
  ].join(' ');
}
