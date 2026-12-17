import { workosCallbackBaseUrl } from "@/lib/deployment-env.js";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import { notFound } from "next/navigation";
import { getDb } from "@/compliance/db";
import {
  evidenceEvents,
  frameworkTemplates,
  frameworkVersions,
  packs,
  packRevisions,
  projects,
  sectionReviews,
} from "@/compliance/db/schema";
import { requireProjectAccess } from "@/compliance/lib/auth";
import { calculateReviewState, frameworkDefinitionSchema } from "@/compliance/lib/framework";
import { canWrite } from "@/compliance/lib/entitlements";
import { AppHeader } from "@/compliance/components/app-header";
import { AppSidebar } from "@/compliance/components/app-sidebar";
import {
  ProjectToken,
  CopyMcpUrl,
  DeleteProjectButton,
  RevokeDesktop,
  ExportPackButton,
} from "@/compliance/components/project-actions";
import { PackEditor } from "@/compliance/components/pack-editor";

export const dynamic = "force-dynamic";

const roleWeight = { viewer: 0, editor: 1, admin: 2, owner: 3 };

export default async function ProjectPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const access = await requireProjectAccess(projectId);
  const [project] = await getDb()
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organisationId, access.organisation.id)))
    .limit(1);
  if (!project) notFound();
  const [packRows, projectEvidence] = await Promise.all([
    getDb()
      .select({ pack: packs, version: frameworkVersions, template: frameworkTemplates })
      .from(packs)
      .innerJoin(frameworkVersions, eq(packs.frameworkVersionId, frameworkVersions.id))
      .innerJoin(frameworkTemplates, eq(frameworkVersions.templateId, frameworkTemplates.id))
      .where(eq(packs.projectId, projectId)),
    getDb()
      .select()
      .from(evidenceEvents)
      .where(eq(evidenceEvents.projectId, projectId))
      .orderBy(desc(evidenceEvents.sourceTimestamp)),
  ]);
  const mcpUrl = `${workosCallbackBaseUrl() ?? ""}/api/compliance/mcp/${projectId}`;
  const canEdit = roleWeight[access.membership.role] >= roleWeight.editor;
  const canReview = roleWeight[access.membership.role] >= roleWeight.admin;
  const writable = canWrite(access.organisation.entitlement, access.organisation.trialEndsAt);

  return (
    <div className="shell">
      <AppHeader />
      <div className="app-grid">
        <AppSidebar organisationName={access.organisation.name} active="Projects" />
        <main className="main">
          <div className="page-head">
            <div>
              <h1>{project.name}</h1>
              <p>{project.purpose}</p>
            </div>
            {access.membership.role === "owner" && <DeleteProjectButton projectId={project.id} />}
          </div>
          <details className="card connection-card">
            <summary>Desktop and agent connections</summary>
            <div className="card-body">
              <p className="muted">
                Use this project-bound Streamable HTTP endpoint in Codex, Claude Code, or Cursor.
              </p>
              <div className="code-box">
                <span>{mcpUrl}</span>
                <CopyMcpUrl url={mcpUrl} />
              </div>
              <RevokeDesktop projectId={projectId} />
              {canEdit && <ProjectToken projectId={projectId} />}
            </div>
          </details>

          <div className="pack-list">
            {await Promise.all(
              packRows.map(async ({ pack, version, template }) => {
                const [revisionRows, reviews, upgrades] = await Promise.all([
                  getDb()
                    .select()
                    .from(packRevisions)
                    .where(eq(packRevisions.packId, pack.id))
                    .orderBy(desc(packRevisions.revision)),
                  getDb().select().from(sectionReviews).where(eq(sectionReviews.packId, pack.id)),
                  getDb()
                    .select({ id: frameworkVersions.id, version: frameworkVersions.version })
                    .from(frameworkVersions)
                    .where(
                      and(
                        eq(frameworkVersions.templateId, version.templateId),
                        eq(frameworkVersions.state, "published"),
                        gt(frameworkVersions.version, version.version)
                      )
                    )
                    .orderBy(asc(frameworkVersions.version)),
                ]);
                const current = revisionRows.find((item) => item.revision === pack.currentRevision);
                if (!current) return null;
                const definition = frameworkDefinitionSchema.parse(version.definition);
                const snapshot = current.snapshot as {
                  values?: Record<string, unknown>;
                  evidenceIds?: string[];
                };
                return (
                  <section className="card pack-card" key={pack.id}>
                    <div className="section-head">
                      <div>
                        <h2>{template.name}</h2>
                        <small className="muted">
                          Version {version.version} · revision {pack.currentRevision}
                        </small>
                      </div>
                      <ExportPackButton packId={pack.id} />
                    </div>
                    <PackEditor
                      key={pack.id + ":" + pack.currentRevision}
                      packId={pack.id}
                      revision={pack.currentRevision}
                      definition={definition}
                      initialValues={snapshot.values ?? {}}
                      initialEvidenceIds={snapshot.evidenceIds ?? []}
                      evidence={projectEvidence.map((item) => ({
                        id: item.id,
                        label: item.sourceLabel,
                        category: item.category,
                      }))}
                      reviews={definition.sections.map((section) => {
                        const review = reviews.find((item) => item.sectionKey === section.key);
                        return {
                          sectionKey: section.key,
                          state: calculateReviewState({
                            reviewedRevision: review?.reviewedRevision,
                            currentRevision: pack.currentRevision,
                            dueAt: review?.dueAt ?? undefined,
                          }),
                          dueAt: review?.dueAt?.toISOString(),
                        };
                      })}
                      revisions={revisionRows.map((item) => ({
                        revision: item.revision,
                        rationale: item.rationale,
                        createdAt: item.createdAt.toISOString(),
                      }))}
                      upgrades={upgrades}
                      canEdit={canEdit}
                      canReview={canReview}
                      writable={writable}
                    />
                  </section>
                );
              })
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
