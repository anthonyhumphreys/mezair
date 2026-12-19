import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { projects } from "@/compliance/db/schema";
import { requireOrganisation, requireOrganisationRole } from "./organisation";

export type AppRole = "owner" | "admin" | "editor" | "viewer";

export async function requireProjectAccess(projectId: string, minimumRole: AppRole = "viewer") {
  return projectForWorkspace(projectId, await requireOrganisationRole(minimumRole));
}

export async function projectForWorkspace(
  projectId: string,
  context: Awaited<ReturnType<typeof requireOrganisation>>
) {
  const [project] = await getDb()
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.id, projectId),
        eq(projects.organisationId, context.organisation.id),
        isNull(projects.deletedAt)
      )
    )
    .limit(1);
  if (!project) throw new Error("FORBIDDEN");
  return { ...context, project };
}

export async function requireDeletedProjectOwner(projectId: string) {
  const context = await requireOrganisationRole("owner");
  const [row] = await getDb()
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organisationId, context.organisation.id)))
    .limit(1);
  if (!row) throw new Error("FORBIDDEN");
  return context;
}
