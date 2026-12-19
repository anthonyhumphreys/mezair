import { and, eq, isNull, or } from "drizzle-orm";
import { audits, projects } from "@/compliance/db/schema";

export function activeProject(organisationId: string) {
  return and(eq(projects.organisationId, organisationId), isNull(projects.deletedAt));
}

// Use with a left join on audits.projectId to preserve workspace-level audits.
export function visibleAudit(organisationId: string) {
  return and(eq(audits.organisationId, organisationId), or(isNull(audits.projectId), activeProject(organisationId)));
}
