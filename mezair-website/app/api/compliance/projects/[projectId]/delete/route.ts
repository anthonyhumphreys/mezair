import { eq } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { auditEvents, desktopGrants, desktopTokens, projects, projectTokens } from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { requireProjectAccess } from "@/compliance/lib/auth";

export const POST = apiRoute(
  async (_: Request, { params }: { params: Promise<{ projectId: string }> }) => {
    const { projectId } = await params;
    const access = await requireProjectAccess(projectId, "owner");
    const now = new Date();
    const purgeAfter = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    await getDb().transaction(async (tx) => {
      await tx.update(projects).set({ deletedAt: now, purgeAfter }).where(eq(projects.id, projectId));
      for (const table of [projectTokens, desktopGrants, desktopTokens]) {
        await tx.delete(table).where(eq(table.projectId, projectId));
      }
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: access.organisation.id,
          projectId,
          actorId: access.userId,
          action: "project.deleted",
          targetType: "project",
          targetId: projectId,
          metadata: { purgeAfter: purgeAfter.toISOString() },
        })
      );
    });
    return Response.json({ deletedAt: now, purgeAfter });
  },
  { mutating: true }
);
