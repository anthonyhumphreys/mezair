import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/compliance/db";
import { auditEvents, packs, packRevisions } from "@/compliance/db/schema";
import { apiRoute, readJson } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { requireProjectAccess } from "@/compliance/lib/auth";
import { assertWritable } from "@/compliance/lib/entitlements";

const inputSchema = z.object({
  baseRevision: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  rationale: z.string().min(3).max(2000),
});
export const POST = apiRoute(
  async (request: Request, { params }: { params: Promise<{ packId: string }> }) => {
    const input = inputSchema.parse(await readJson(request));
    const { packId } = await params;
    const [pack] = await getDb().select().from(packs).where(eq(packs.id, packId)).limit(1);
    if (!pack) return Response.json({ error: "Pack not found" }, { status: 404 });
    const access = await requireProjectAccess(pack.projectId, "editor");
    assertWritable(access.organisation.entitlement, access.organisation.trialEndsAt);
    const result = await getDb().transaction(async (tx) => {
      const [current] = await tx.select().from(packs).where(eq(packs.id, packId)).for("update");
      if (current?.currentRevision !== input.baseRevision || current.currentRevision !== pack.currentRevision)
        throw new Error("REVISION_CONFLICT");
      const [source] = await tx
        .select()
        .from(packRevisions)
        .where(and(eq(packRevisions.packId, packId), eq(packRevisions.revision, input.revision)))
        .limit(1);
      if (!source) throw new Error("REVISION_NOT_FOUND");
      const upgrades = await tx
        .select({ id: auditEvents.id })
        .from(auditEvents)
        .innerJoin(packRevisions, eq(auditEvents.targetId, sql<string>`${packRevisions.id}::text`))
        .where(
          and(
            eq(packRevisions.packId, packId),
            gt(packRevisions.revision, input.revision),
            eq(auditEvents.action, "pack.framework_upgraded")
          )
        )
        .limit(1);
      if (upgrades.length) throw new Error("ROLLBACK_FRAMEWORK_MISMATCH");
      const next = pack.currentRevision + 1;
      const updated = await tx
        .update(packs)
        .set({ currentRevision: next })
        .where(and(eq(packs.id, packId), eq(packs.currentRevision, pack.currentRevision)))
        .returning();
      if (!updated.length) throw new Error("REVISION_CONFLICT");
      const [revision] = await tx
        .insert(packRevisions)
        .values({
          packId,
          revision: next,
          snapshot: source.snapshot,
          rationale: input.rationale,
          actorId: access.userId,
          sourceRevisionId: source.id,
        })
        .returning();
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: access.organisation.id,
          projectId: pack.projectId,
          actorId: access.userId,
          action: "pack.rolled_back",
          targetType: "pack_revision",
          targetId: revision.id,
          metadata: { sourceRevision: input.revision, revision: next },
        })
      );
      return revision;
    });
    return Response.json(result);
  },
  { mutating: true }
);
