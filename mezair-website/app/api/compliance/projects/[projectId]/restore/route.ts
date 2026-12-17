import { and, eq, gt, isNotNull } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { auditEvents, projects } from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { requireDeletedProjectOwner } from "@/compliance/lib/auth";

export const POST = apiRoute(
  async (_: Request, { params }: { params: Promise<{ projectId: string }> }) => {
    const { projectId } = await params;
    const session = await requireDeletedProjectOwner(projectId);
    const [project] = await getDb().select().from(projects).where(eq(projects.id, projectId)).limit(1);
    if (!project) throw new Error("PROJECT_NOT_FOUND");
    const restored = await getDb().transaction(async (tx) => {
      const rows = await tx
        .update(projects)
        .set({ deletedAt: null, purgeAfter: null })
        .where(
          and(eq(projects.id, projectId), isNotNull(projects.deletedAt), gt(projects.purgeAfter, new Date()))
        )
        .returning();
      if (!rows.length) return [];
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: project.organisationId,
          projectId,
          actorId: session.userId,
          action: "project.restored",
          targetType: "project",
          targetId: projectId,
        })
      );
      return rows;
    });
    return restored.length
      ? Response.json({ restored: true })
      : Response.json({ error: "Restore window expired" }, { status: 410 });
  },
  { mutating: true }
);
