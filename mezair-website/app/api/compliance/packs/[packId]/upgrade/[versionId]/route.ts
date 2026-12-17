import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/compliance/db";
import { auditEvents, frameworkVersions, packRevisions, packs } from "@/compliance/db/schema";
import { apiRoute, readJson } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { requireProjectAccess } from "@/compliance/lib/auth";
import { assertWritable } from "@/compliance/lib/entitlements";
import { diffFrameworks, frameworkDefinitionSchema } from "@/compliance/lib/framework";

async function loadUpgrade(packId: string, versionId: string) {
  const [pack] = await getDb().select().from(packs).where(eq(packs.id, packId)).limit(1);
  if (!pack) throw new Error("PACK_NOT_FOUND");
  const access = await requireProjectAccess(pack.projectId, "editor");
  const [current] = await getDb()
    .select()
    .from(frameworkVersions)
    .where(eq(frameworkVersions.id, pack.frameworkVersionId))
    .limit(1);
  const [target] = await getDb()
    .select()
    .from(frameworkVersions)
    .where(
      and(
        eq(frameworkVersions.id, versionId),
        eq(frameworkVersions.state, "published"),
        eq(frameworkVersions.templateId, current.templateId)
      )
    )
    .limit(1);
  if (!target) throw new Error("INVALID_FRAMEWORK_UPGRADE");
  const from = frameworkDefinitionSchema.parse(current.definition);
  const to = frameworkDefinitionSchema.parse(target.definition);
  return { pack, access, target, from, to, changes: diffFrameworks(from, to) };
}

export const GET = apiRoute(
  async (_: Request, { params }: { params: Promise<{ packId: string; versionId: string }> }) => {
    const { packId, versionId } = await params;
    const upgrade = await loadUpgrade(packId, versionId);
    return Response.json({
      fromVersion: upgrade.pack.frameworkVersionId,
      toVersion: versionId,
      changes: upgrade.changes,
    });
  }
);

const inputSchema = z.object({
  baseRevision: z.number().int().nonnegative(),
  acknowledgeIncompatible: z.boolean(),
});
export const POST = apiRoute(
  async (request: Request, { params }: { params: Promise<{ packId: string; versionId: string }> }) => {
    const input = inputSchema.parse(await readJson(request));
    const { packId, versionId } = await params;
    const upgrade = await loadUpgrade(packId, versionId);
    assertWritable(upgrade.access.organisation.entitlement, upgrade.access.organisation.trialEndsAt);
    if (upgrade.changes.incompatible.length && !input.acknowledgeIncompatible)
      return Response.json(
        { error: "Incompatible fields require acknowledgement", changes: upgrade.changes },
        { status: 409 }
      );
    if (upgrade.pack.currentRevision !== input.baseRevision)
      return Response.json(
        { error: "REVISION_CONFLICT", currentRevision: upgrade.pack.currentRevision },
        { status: 409 }
      );
    const result = await getDb().transaction(async (tx) => {
      const [currentRevision] = await tx
        .select()
        .from(packRevisions)
        .where(eq(packRevisions.packId, packId))
        .orderBy(desc(packRevisions.revision))
        .limit(1);
      const currentValues = (currentRevision.snapshot as { values?: Record<string, unknown> }).values ?? {};
      const allowed = new Set(
        upgrade.to.sections.flatMap((section) => section.fields).map((field) => field.key)
      );
      const incompatible = new Set(upgrade.changes.incompatible);
      const values = Object.fromEntries(
        Object.entries(currentValues).filter(([key]) => allowed.has(key) && !incompatible.has(key))
      );
      const next = input.baseRevision + 1;
      const updated = await tx
        .update(packs)
        .set({ frameworkVersionId: versionId, currentRevision: next })
        .where(and(eq(packs.id, packId), eq(packs.currentRevision, input.baseRevision)))
        .returning();
      if (!updated.length) throw new Error("REVISION_CONFLICT");
      const [revision] = await tx
        .insert(packRevisions)
        .values({
          packId,
          revision: next,
          snapshot: {
            values,
            evidenceIds: (currentRevision.snapshot as { evidenceIds?: string[] }).evidenceIds ?? [],
          },
          rationale: `Framework upgraded to version ${upgrade.target.version}`,
          actorId: upgrade.access.userId,
          sourceRevisionId: currentRevision.id,
        })
        .returning();
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: upgrade.access.organisation.id,
          projectId: upgrade.pack.projectId,
          actorId: upgrade.access.userId,
          action: "pack.framework_upgraded",
          targetType: "pack_revision",
          targetId: revision.id,
          metadata: { frameworkVersionId: versionId, revision: next, changes: upgrade.changes },
        })
      );
      return revision;
    });
    return Response.json({ revision: result.revision, changes: upgrade.changes });
  },
  { mutating: true }
);
