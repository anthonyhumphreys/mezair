export type AuditRecord = {
  organisationId: string;
  projectId?: string | null;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
};

export function auditRecord(input: AuditRecord) {
  return {
    organisationId: input.organisationId,
    projectId: input.projectId ?? null,
    actorId: input.actorId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    metadata: input.metadata ?? {},
  };
}
