import { and, desc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import {
  auditEvents,
  auditFindings,
  audits,
  evidenceEvents,
  frameworkTemplates,
  frameworkVersions,
  organisations,
  packPatchRequests,
  packs,
  packRevisions,
  projects,
  sectionReviews,
} from "@/compliance/db/schema";
import { assertWritable } from "./entitlements";
import { auditRecord } from "./audit";
import {
  applyPackPatch,
  calculateCompleteness,
  calculateReviewState,
  frameworkDefinitionSchema,
  getMissingRequiredFields,
  patchPackInput,
  referencedEvidence,
} from "./framework";
import { assertSafeAgentPayload } from "./security";

export async function getProjectContext(projectId: string) {
  const db = getDb();
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!project) throw new Error("PROJECT_NOT_FOUND");
  const activePacks = await db
    .select({ pack: packs, framework: frameworkVersions, template: frameworkTemplates })
    .from(packs)
    .innerJoin(frameworkVersions, eq(packs.frameworkVersionId, frameworkVersions.id))
    .innerJoin(frameworkTemplates, eq(frameworkVersions.templateId, frameworkTemplates.id))
    .where(eq(packs.projectId, projectId));
  return {
    project: { id: project.id, name: project.name, purpose: project.purpose },
    frameworks: activePacks.map(({ pack, framework, template }) => ({
      packId: pack.id,
      key: template.key,
      name: template.name,
      versionId: framework.id,
      version: framework.version,
      revision: pack.currentRevision,
    })),
    evidencePolicy:
      "Submit structured material facts only. Never submit raw code, chat logs, or transcripts.",
    writingInstructions:
      "Use factual, attributable claims. Link each changed claim to evidence and flag uncertainty.",
  };
}

export async function getProjectSnapshot(projectId: string) {
  const rows = await getDb()
    .select({ pack: packs, framework: frameworkVersions, template: frameworkTemplates })
    .from(packs)
    .innerJoin(frameworkVersions, eq(packs.frameworkVersionId, frameworkVersions.id))
    .innerJoin(frameworkTemplates, eq(frameworkVersions.templateId, frameworkTemplates.id))
    .where(eq(packs.projectId, projectId));

  return Promise.all(
    rows.map(async ({ pack, framework, template }) => {
      const [revision] = await getDb()
        .select()
        .from(packRevisions)
        .where(and(eq(packRevisions.packId, pack.id), eq(packRevisions.revision, pack.currentRevision)))
        .limit(1);
      return {
        packId: pack.id,
        framework: {
          key: template.key,
          name: template.name,
          version: framework.version,
          definition: framework.definition,
        },
        revision: pack.currentRevision,
        snapshot: revision?.snapshot ?? { values: {}, evidenceIds: [] },
      };
    })
  );
}

async function consumeMcpWrite(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  organisationId: string
) {
  const updated = await tx
    .update(organisations)
    .set({ mcpWriteCount: sql`${organisations.mcpWriteCount} + 1` })
    .where(
      and(
        eq(organisations.id, organisationId),
        or(
          eq(organisations.entitlement, "active"),
          and(
            eq(organisations.entitlement, "trialing"),
            gt(organisations.trialEndsAt, new Date()),
            lt(organisations.mcpWriteCount, 250)
          )
        )
      )
    )
    .returning({ count: organisations.mcpWriteCount });
  if (!updated.length) throw new Error("ORGANISATION_READ_ONLY_OR_MCP_LIMIT");
}

export async function startAudit(input: {
  organisationId: string;
  projectId: string;
  actorId: string;
  idempotencyKey: string;
  name: string;
  sourceLabel: string;
  sourceUri?: string;
}) {
  assertSafeAgentPayload(input);
  return getDb().transaction(async (tx) => {
    const [organisation] = await tx
      .select()
      .from(organisations)
      .where(eq(organisations.id, input.organisationId))
      .for("update");
    if (!organisation || organisation.deletedAt) throw new Error("ORGANISATION_NOT_FOUND");
    const [replay] = await tx
      .select()
      .from(audits)
      .where(
        and(eq(audits.organisationId, input.organisationId), eq(audits.idempotencyKey, input.idempotencyKey))
      )
      .limit(1);
    if (replay) {
      if (replay.projectId !== input.projectId) throw new Error("IDEMPOTENCY_KEY_CONFLICT");
      return { auditId: replay.id, deduplicated: true };
    }
    assertWritable(organisation.entitlement, organisation.trialEndsAt);
    const [audit] = await tx
      .insert(audits)
      .values({
        organisationId: input.organisationId,
        projectId: input.projectId,
        createdBy: input.actorId,
        name: input.name,
        sourceType: "agent",
        sourceLabel: input.sourceLabel,
        targetUrl: input.sourceUri ?? null,
        idempotencyKey: input.idempotencyKey,
        status: "running",
        sourceCount: 1,
      })
      .returning();
    await tx.insert(auditEvents).values(
      auditRecord({
        organisationId: input.organisationId,
        projectId: input.projectId,
        actorId: input.actorId,
        action: "audit.started",
        targetType: "audit",
        targetId: audit.id,
        metadata: { sourceLabel: input.sourceLabel, sourceUri: input.sourceUri },
      })
    );
    return { auditId: audit.id, deduplicated: false };
  });
}

export async function recordAuditFinding(input: {
  organisationId: string;
  projectId: string;
  actorId: string;
  auditId: string;
  idempotencyKey: string;
  category: string;
  severity: "low" | "medium" | "high" | "critical";
  title: string;
  summary: string;
  evidenceExcerpt: string;
  sourceLabel: string;
  sourceLocator?: string;
  recommendation: string;
}) {
  assertSafeAgentPayload(input);
  return getDb().transaction(async (tx) => {
    const [organisation] = await tx
      .select()
      .from(organisations)
      .where(eq(organisations.id, input.organisationId))
      .for("update");
    if (!organisation || organisation.deletedAt) throw new Error("ORGANISATION_NOT_FOUND");
    const [audit] = await tx
      .select({ id: audits.id, status: audits.status })
      .from(audits)
      .where(
        and(
          eq(audits.id, input.auditId),
          eq(audits.organisationId, input.organisationId),
          eq(audits.projectId, input.projectId)
        )
      )
      .limit(1);
    if (!audit) throw new Error("AUDIT_NOT_FOUND");
    const [replay] = await tx
      .select()
      .from(auditFindings)
      .where(
        and(eq(auditFindings.auditId, input.auditId), eq(auditFindings.idempotencyKey, input.idempotencyKey))
      )
      .limit(1);
    if (replay) return { findingId: replay.id, deduplicated: true };
    if (audit.status === "completed") throw new Error("AUDIT_COMPLETED");
    await consumeMcpWrite(tx, input.organisationId);
    const [finding] = await tx
      .insert(auditFindings)
      .values({
        auditId: input.auditId,
        idempotencyKey: input.idempotencyKey,
        category: input.category,
        severity: input.severity,
        title: input.title,
        summary: input.summary,
        evidenceExcerpt: input.evidenceExcerpt,
        sourceLabel: input.sourceLabel,
        sourceLocator: input.sourceLocator,
        recommendation: input.recommendation,
      })
      .returning();
    await tx
      .update(audits)
      .set({ findingCount: sql`${audits.findingCount} + 1` })
      .where(eq(audits.id, input.auditId));
    await tx.insert(auditEvents).values(
      auditRecord({
        organisationId: input.organisationId,
        projectId: input.projectId,
        actorId: input.actorId,
        action: "audit.finding_recorded",
        targetType: "audit_finding",
        targetId: finding.id,
        metadata: { auditId: input.auditId, category: input.category, severity: input.severity },
      })
    );
    return { findingId: finding.id, deduplicated: false };
  });
}

export async function completeAudit(input: {
  organisationId: string;
  projectId: string;
  actorId: string;
  auditId: string;
}) {
  return getDb().transaction(async (tx) => {
    const [organisation] = await tx
      .select()
      .from(organisations)
      .where(eq(organisations.id, input.organisationId))
      .for("update");
    if (!organisation || organisation.deletedAt) throw new Error("ORGANISATION_NOT_FOUND");
    const [current] = await tx
      .select()
      .from(audits)
      .where(
        and(
          eq(audits.id, input.auditId),
          eq(audits.organisationId, input.organisationId),
          eq(audits.projectId, input.projectId)
        )
      )
      .limit(1);
    if (!current) throw new Error("AUDIT_NOT_FOUND");
    if (current.status === "completed")
      return { auditId: input.auditId, findingCount: current.findingCount, deduplicated: true };
    assertWritable(organisation.entitlement, organisation.trialEndsAt);
    const [updated] = await tx
      .update(audits)
      .set({ status: "completed", completedAt: new Date(), error: null })
      .where(
        and(
          eq(audits.id, input.auditId),
          eq(audits.organisationId, input.organisationId),
          eq(audits.projectId, input.projectId)
        )
      )
      .returning();
    if (!updated) throw new Error("AUDIT_NOT_FOUND");
    await tx.insert(auditEvents).values(
      auditRecord({
        organisationId: input.organisationId,
        projectId: input.projectId,
        actorId: input.actorId,
        action: "audit.completed",
        targetType: "audit",
        targetId: input.auditId,
        metadata: { findingCount: updated.findingCount },
      })
    );
    return { auditId: input.auditId, findingCount: updated.findingCount, deduplicated: false };
  });
}

export async function recordEvidence(input: {
  organisationId: string;
  projectId: string;
  idempotencyKey: string;
  category: string;
  facts: Record<string, unknown>;
  sourceLabel: string;
  sourceUri?: string;
  sourceTimestamp: string;
  contentHash?: string;
  actorId: string;
  clientId: string;
}) {
  assertSafeAgentPayload(input);
  const sourceTimestamp = new Date(input.sourceTimestamp);
  if (Number.isNaN(sourceTimestamp.getTime())) throw new Error("INVALID_SOURCE_TIMESTAMP");
  return getDb().transaction(async (tx) => {
    const [organisation] = await tx
      .select()
      .from(organisations)
      .where(eq(organisations.id, input.organisationId))
      .for("update");
    if (!organisation || organisation.deletedAt) throw new Error("ORGANISATION_NOT_FOUND");
    const [existing] = await tx
      .select()
      .from(evidenceEvents)
      .where(
        and(
          eq(evidenceEvents.projectId, input.projectId),
          eq(evidenceEvents.idempotencyKey, input.idempotencyKey)
        )
      )
      .limit(1);
    if (existing) return { eventId: existing.id, deduplicated: true };
    await consumeMcpWrite(tx, input.organisationId);
    const [event] = await tx
      .insert(evidenceEvents)
      .values({
        projectId: input.projectId,
        idempotencyKey: input.idempotencyKey,
        category: input.category,
        facts: input.facts,
        sourceLabel: input.sourceLabel,
        sourceUri: input.sourceUri,
        sourceTimestamp,
        contentHash: input.contentHash,
        actorId: input.actorId,
        clientId: input.clientId,
      })
      .returning();
    await tx.insert(auditEvents).values(
      auditRecord({
        organisationId: input.organisationId,
        projectId: input.projectId,
        actorId: input.actorId,
        action: "evidence.recorded",
        targetType: "evidence_event",
        targetId: event.id,
        metadata: { category: input.category, clientId: input.clientId },
      })
    );
    return { eventId: event.id, deduplicated: false };
  });
}

export async function commitPackPatch(
  input: {
    organisationId: string;
    projectId: string;
    packId: string;
    actorId: string;
  } & ReturnType<typeof patchPackInput.parse>,
  options: { meterMcpWrite?: boolean; desktop?: boolean } = { meterMcpWrite: true }
) {
  assertSafeAgentPayload(input);
  const parsed = patchPackInput.parse(input);
  return getDb().transaction(async (tx) => {
    const [organisation] = await tx
      .select()
      .from(organisations)
      .where(eq(organisations.id, input.organisationId))
      .for("update");
    if (!organisation || organisation.deletedAt) throw new Error("ORGANISATION_NOT_FOUND");
    const [lockedPack] = await tx
      .select()
      .from(packs)
      .where(and(eq(packs.id, input.packId), eq(packs.projectId, input.projectId)))
      .for("update");
    if (!lockedPack) throw new Error("PACK_NOT_FOUND");
    const [replay] = await tx
      .select()
      .from(packPatchRequests)
      .where(
        and(
          eq(packPatchRequests.packId, input.packId),
          eq(packPatchRequests.idempotencyKey, parsed.idempotencyKey)
        )
      )
      .limit(1);
    if (replay) return { ...(replay.result as Record<string, unknown>), deduplicated: true };
    const [packRow] = await tx
      .select({ pack: packs, framework: frameworkVersions })
      .from(packs)
      .innerJoin(frameworkVersions, eq(packs.frameworkVersionId, frameworkVersions.id))
      .where(and(eq(packs.id, input.packId), eq(packs.projectId, input.projectId)))
      .limit(1);
    if (!packRow) throw new Error("PACK_NOT_FOUND");
    if (packRow.pack.currentRevision !== parsed.baseRevision) {
      const error = new Error("REVISION_CONFLICT") as Error & { currentRevision: number };
      error.currentRevision = packRow.pack.currentRevision;
      throw error;
    }
    const definition = frameworkDefinitionSchema.parse(packRow.framework.definition);
    const [current] = await tx
      .select()
      .from(packRevisions)
      .where(eq(packRevisions.packId, input.packId))
      .orderBy(desc(packRevisions.revision))
      .limit(1);
    const previousLinks = (current?.snapshot as { evidenceIds?: string[] })?.evidenceIds ?? [];
    if (
      !parsed.patches.length &&
      previousLinks.length === parsed.evidenceIds.length &&
      parsed.evidenceIds.every((id) => previousLinks.includes(id))
    )
      throw new Error("EMPTY_REVISION");
    const values = applyPackPatch(
      definition,
      (current?.snapshot as { values?: Record<string, unknown> })?.values ?? {},
      parsed.patches
    );
    const references = referencedEvidence(definition, values, parsed.evidenceIds);
    if (references.length) {
      const evidence = await tx
        .select({ id: evidenceEvents.id })
        .from(evidenceEvents)
        .where(and(eq(evidenceEvents.projectId, input.projectId), inArray(evidenceEvents.id, references)));
      if (evidence.length !== references.length) throw new Error("CROSS_PROJECT_EVIDENCE");
    }
    const nextRevision = parsed.baseRevision + 1;
    if (options.meterMcpWrite !== false) await consumeMcpWrite(tx, input.organisationId);
    const [revision] = await tx
      .insert(packRevisions)
      .values({
        packId: input.packId,
        revision: nextRevision,
        snapshot: { values, evidenceIds: parsed.evidenceIds },
        rationale: parsed.rationale,
        actorId: input.actorId,
      })
      .returning();
    const updated = await tx
      .update(packs)
      .set({ currentRevision: nextRevision })
      .where(and(eq(packs.id, input.packId), eq(packs.currentRevision, parsed.baseRevision)))
      .returning();
    if (!updated.length) throw new Error("REVISION_CONFLICT");
    const result = {
      revision: nextRevision,
      revisionId: revision.id,
      completeness: calculateCompleteness(definition, values),
      deduplicated: false,
    };
    await tx
      .insert(packPatchRequests)
      .values({ packId: input.packId, idempotencyKey: parsed.idempotencyKey, result });
    await tx.insert(auditEvents).values(
      auditRecord({
        organisationId: input.organisationId,
        projectId: input.projectId,
        actorId: input.actorId,
        action: "pack.updated",
        targetType: "pack_revision",
        targetId: revision.id,
        metadata: {
          packId: input.packId,
          revision: nextRevision,
          changedFields: parsed.patches.map((patch) => patch.field),
          source: options.desktop ? "desktop" : options.meterMcpWrite === false ? "browser" : "mcp",
        },
      })
    );
    return result;
  });
}

export async function getPackStatus(projectId: string, includeEditor = false) {
  const rows = await getDb()
    .select({ pack: packs, framework: frameworkVersions })
    .from(packs)
    .innerJoin(frameworkVersions, eq(packs.frameworkVersionId, frameworkVersions.id))
    .where(eq(packs.projectId, projectId));
  return Promise.all(
    rows.map(async ({ pack, framework }) => {
      const [revision] = await getDb()
        .select()
        .from(packRevisions)
        .where(and(eq(packRevisions.packId, pack.id), eq(packRevisions.revision, pack.currentRevision)))
        .limit(1);
      const reviews = await getDb().select().from(sectionReviews).where(eq(sectionReviews.packId, pack.id));
      const definition = frameworkDefinitionSchema.parse(framework.definition);
      const values = (revision?.snapshot as { values?: Record<string, unknown> })?.values ?? {};
      const missingRequirements = getMissingRequiredFields(definition, values);
      const evidenceIds = (revision?.snapshot as { evidenceIds?: string[] })?.evidenceIds ?? [];
      const hasRecordedValues = Object.values(values).some(
        (value) => value !== null && value !== "" && (!Array.isArray(value) || value.length > 0)
      );
      return {
        packId: pack.id,
        revision: pack.currentRevision,
        ...(includeEditor ? { sections: definition.sections, values, evidenceIds } : {}),
        completeness: calculateCompleteness(definition, values),
        missingRequirements,
        unresolvedHighRisk: values.high_residual_risk === true,
        unsupportedClaims: hasRecordedValues && evidenceIds.length === 0,
        reviews: definition.sections.map((section) => {
          const review = reviews.find((item) => item.sectionKey === section.key);
          return {
            section: section.key,
            state: calculateReviewState({
              reviewedRevision: review?.reviewedRevision,
              currentRevision: pack.currentRevision,
              dueAt: review?.dueAt ?? undefined,
            }),
          };
        }),
      };
    })
  );
}
