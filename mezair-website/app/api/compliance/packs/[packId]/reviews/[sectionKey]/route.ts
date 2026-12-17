import { eq } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { auditEvents, frameworkVersions, packs, sectionReviews } from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { requireProjectAccess } from "@/compliance/lib/auth";
import { assertWritable } from "@/compliance/lib/entitlements";
import { frameworkDefinitionSchema } from "@/compliance/lib/framework";

export const POST = apiRoute(
  async (_: Request, { params }: { params: Promise<{ packId: string; sectionKey: string }> }) => {
    const { packId, sectionKey } = await params;
    const [row] = await getDb()
      .select({ pack: packs, framework: frameworkVersions })
      .from(packs)
      .innerJoin(frameworkVersions, eq(packs.frameworkVersionId, frameworkVersions.id))
      .where(eq(packs.id, packId))
      .limit(1);
    if (!row) throw new Error("PACK_NOT_FOUND");

    const access = await requireProjectAccess(row.pack.projectId, "admin");
    assertWritable(access.organisation.entitlement, access.organisation.trialEndsAt);
    const definition = frameworkDefinitionSchema.parse(row.framework.definition);
    const section = definition.sections.find((item) => item.key === sectionKey);
    if (!section) throw new Error("SECTION_NOT_FOUND");
    const reviewedAt = new Date();
    const dueAt = new Date(reviewedAt.getTime() + section.reviewIntervalDays * 86_400_000);

    const review = await getDb().transaction(async (tx) => {
      const [updated] = await tx
        .insert(sectionReviews)
        .values({
          packId,
          sectionKey,
          reviewedRevision: row.pack.currentRevision,
          status: "reviewed",
          reviewedBy: access.userId,
          reviewedAt,
          dueAt
        })
        .onConflictDoUpdate({
          target: [sectionReviews.packId, sectionReviews.sectionKey],
          set: {
            reviewedRevision: row.pack.currentRevision,
            status: "reviewed",
            reviewedBy: access.userId,
            reviewedAt,
            dueAt
          }
        })
        .returning();
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: access.organisation.id,
          projectId: row.pack.projectId,
          actorId: access.userId,
          action: "section.reviewed",
          targetType: "pack_section",
          targetId: `${packId}:${sectionKey}`,
          metadata: { revision: row.pack.currentRevision, dueAt: dueAt.toISOString() }
        })
      );
      return updated;
    });

    return Response.json(review);
  },
  { mutating: true }
);
