import { eq } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { auditEvents, frameworkVersions, packs, sectionReviews } from "@/compliance/db/schema";
import { auditRecord } from "@/compliance/lib/audit";
import { requireProjectAccess } from "@/compliance/lib/auth";
import { assertWritable } from "@/compliance/lib/entitlements";
import { frameworkDefinitionSchema } from "@/compliance/lib/framework";

import type { projectForWorkspace } from "./auth";

export async function reviewSection(
  packId: string,
  sectionKey: string,
  revision: number,
  desktop?: Awaited<ReturnType<typeof projectForWorkspace>>
) {
  const [row] = await getDb()
    .select({ pack: packs, framework: frameworkVersions })
    .from(packs)
    .innerJoin(frameworkVersions, eq(packs.frameworkVersionId, frameworkVersions.id))
    .where(eq(packs.id, packId))
    .limit(1);
  if (!row) throw new Error("PACK_NOT_FOUND");

  const access = desktop ?? (await requireProjectAccess(row.pack.projectId, "admin"));
  if (access.project.id !== row.pack.projectId || !["admin", "owner"].includes(access.membership.role))
    throw new Error("FORBIDDEN");
  if (row.pack.currentRevision !== revision) throw new Error("REVISION_CONFLICT");
  assertWritable(access.organisation.entitlement, access.organisation.trialEndsAt);
  const definition = frameworkDefinitionSchema.parse(row.framework.definition);
  const section = definition.sections.find((item) => item.key === sectionKey);
  if (!section) throw new Error("SECTION_NOT_FOUND");
  const reviewedAt = new Date();
  const dueAt = new Date(reviewedAt.getTime() + section.reviewIntervalDays * 86_400_000);

  const review = await getDb().transaction(async (tx) => {
    const [current] = await tx.select().from(packs).where(eq(packs.id, packId)).for("update");
    if (current?.currentRevision !== revision) throw new Error("REVISION_CONFLICT");
    const [updated] = await tx
      .insert(sectionReviews)
      .values({
        packId,
        sectionKey,
        reviewedRevision: row.pack.currentRevision,
        status: "reviewed",
        reviewedBy: access.userId,
        reviewedAt,
        dueAt,
      })
      .onConflictDoUpdate({
        target: [sectionReviews.packId, sectionReviews.sectionKey],
        set: {
          reviewedRevision: row.pack.currentRevision,
          status: "reviewed",
          reviewedBy: access.userId,
          reviewedAt,
          dueAt,
        },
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
        metadata: { revision: row.pack.currentRevision, dueAt: dueAt.toISOString() },
      })
    );
    return updated;
  });

  return Response.json(review);
}
