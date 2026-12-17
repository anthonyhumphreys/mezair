import { createHash } from "node:crypto";
import { del, put } from "@vercel/blob";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import {
  auditEvents,
  evidenceEvents,
  exports as exportRecords,
  frameworkTemplates,
  frameworkVersions,
  organisations,
  packs,
  packRevisions,
  projects,
  sectionReviews,
} from "@/compliance/db/schema";
import { auditRecord } from "@/compliance/lib/audit";
import { requireProjectAccess } from "@/compliance/lib/auth";
import { calculateReviewState, frameworkDefinitionSchema } from "@/compliance/lib/framework";
import { createPackPdf } from "@/compliance/lib/pdf";

import { enforceRateLimit } from "./rate-limit";
import type { projectForWorkspace } from "./auth";

export async function exportPack(
  packId: string,
  desktop?: { access: Awaited<ReturnType<typeof projectForWorkspace>>; revision: number }
) {
  const [row] = await getDb()
    .select({
      pack: packs,
      revision: packRevisions,
      framework: frameworkVersions,
      template: frameworkTemplates,
      project: projects,
    })
    .from(packs)
    .innerJoin(packRevisions, eq(packRevisions.packId, packs.id))
    .innerJoin(frameworkVersions, eq(packs.frameworkVersionId, frameworkVersions.id))
    .innerJoin(frameworkTemplates, eq(frameworkVersions.templateId, frameworkTemplates.id))
    .innerJoin(projects, eq(packs.projectId, projects.id))
    .where(and(eq(packs.id, packId), eq(packRevisions.revision, packs.currentRevision)))
    .orderBy(desc(packRevisions.revision))
    .limit(1);
  if (!row) throw new Error("PACK_NOT_FOUND");

  const access = desktop?.access ?? (await requireProjectAccess(row.pack.projectId, "viewer"));
  if (access.project.id !== row.pack.projectId) throw new Error("FORBIDDEN");
  if (desktop && desktop.revision !== row.revision.revision) throw new Error("REVISION_CONFLICT");
  await enforceRateLimit(["export:" + access.userId], 20);
  const definition = frameworkDefinitionSchema.parse(row.framework.definition);
  const snapshot = row.revision.snapshot as { values?: Record<string, unknown>; evidenceIds?: string[] };
  const reviews = await getDb().select().from(sectionReviews).where(eq(sectionReviews.packId, packId));
  const evidenceIds = snapshot.evidenceIds ?? [];
  const evidence = evidenceIds.length
    ? await getDb()
        .select()
        .from(evidenceEvents)
        .where(and(eq(evidenceEvents.projectId, row.pack.projectId), inArray(evidenceEvents.id, evidenceIds)))
    : [];

  const bytes = await createPackPdf({
    projectName: row.project.name,
    projectPurpose: row.project.purpose,
    frameworkName: row.template.name,
    frameworkVersion: row.framework.version,
    revision: row.revision.revision,
    definition,
    values: snapshot.values ?? {},
    reviews: definition.sections.map((section) => {
      const review = reviews.find((item) => item.sectionKey === section.key);
      return {
        sectionKey: section.key,
        state: calculateReviewState({
          reviewedRevision: review?.reviewedRevision,
          currentRevision: row.pack.currentRevision,
          dueAt: review?.dueAt ?? undefined,
        }),
        reviewedAt: review?.reviewedAt,
        dueAt: review?.dueAt,
      };
    }),
    evidence: evidence.map((event) => ({
      id: event.id,
      category: event.category,
      sourceLabel: event.sourceLabel,
      sourceTimestamp: event.sourceTimestamp,
      sourceUri: event.sourceUri,
    })),
  });
  const hash = createHash("sha256").update(bytes).digest("hex");
  const blob =
    !desktop && process.env.BLOB_READ_WRITE_TOKEN
      ? await put(`exports/${row.pack.projectId}/${row.revision.id}.pdf`, Buffer.from(bytes), {
          access: "private",
          contentType: "application/pdf",
          addRandomSuffix: true,
        })
      : null;

  try {
    const created = await getDb().transaction(async (tx) => {
      const entitlement = await tx
        .update(organisations)
        .set({ exportCount: sql`${organisations.exportCount} + 1` })
        .where(and(eq(organisations.id, access.organisation.id), isNull(organisations.deletedAt)))
        .returning();
      if (!entitlement.length) throw new Error("ORGANISATION_READ_ONLY_OR_EXPORT_LIMIT");
      const [record] = await tx
        .insert(exportRecords)
        .values({
          projectId: row.pack.projectId,
          packRevisionId: row.revision.id,
          blobUrl: blob?.url ?? null,
          sha256: hash,
          createdBy: access.userId,
        })
        .returning();
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: access.organisation.id,
          projectId: row.pack.projectId,
          actorId: access.userId,
          action: "pack.exported",
          targetType: "export",
          targetId: record.id,
          metadata: { packId, revision: row.revision.revision, sha256: hash },
        })
      );
      return record;
    });
    if (!blob)
      return new Response(new Uint8Array(bytes), {
        headers: {
          "content-type": "application/pdf",
          "content-disposition": 'attachment; filename="compliance-pack-r' + row.revision.revision + '.pdf"',
          "x-content-sha256": hash,
        },
      });
    return Response.json({ exportId: created.id, revision: row.revision.revision, sha256: hash });
  } catch (error) {
    if (blob) await del(blob.url);
    throw error;
  }
}
