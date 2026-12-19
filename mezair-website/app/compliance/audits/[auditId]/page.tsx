import { workosCallbackBaseUrl } from "@/lib/deployment-env.js";
import { visibleAudit } from "@/compliance/lib/project-visibility";
import { and, asc, eq, getTableColumns, isNull } from "drizzle-orm";
import { Bot, CheckCircle2, Clock3, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/compliance/db";
import { auditFindings, audits, projects } from "@/compliance/db/schema";
import { AppHeader } from "@/compliance/components/app-header";
import { AppSidebar } from "@/compliance/components/app-sidebar";
import { AuditResult } from "@/compliance/components/audit-result";
import { requireOrganisation } from "@/compliance/lib/organisation";

export const dynamic = "force-dynamic";

export default async function AuditResultPage({ params }: { params: Promise<{ auditId: string }> }) {
  const { auditId } = await params;
  const { organisation, readOnly } = await requireOrganisation();
  const [audit] = await getDb()
    .select(getTableColumns(audits))
    .from(audits)
    .leftJoin(projects, eq(audits.projectId, projects.id))
    .where(and(eq(audits.id, auditId), visibleAudit(organisation.id)))
    .limit(1);
  if (!audit) notFound();
  const [findings, projectRows] = await Promise.all([
    getDb()
      .select()
      .from(auditFindings)
      .where(eq(auditFindings.auditId, auditId))
      .orderBy(asc(auditFindings.createdAt)),
    getDb()
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(and(eq(projects.organisationId, organisation.id), isNull(projects.deletedAt)))
      .orderBy(asc(projects.name)),
  ]);
  const projectName = audit.projectId
    ? projectRows.find((project) => project.id === audit.projectId)?.name
    : undefined;
  const mcpEndpoint = audit.projectId
    ? `${workosCallbackBaseUrl()}/api/compliance/mcp/${audit.projectId}`
    : null;
  return (
    <div className="shell">
      <AppHeader />
      <div className="app-grid">
        <AppSidebar organisationName={organisation.name} active="Audit mode" />
        <main className="main audit-main">
          <div className="breadcrumb">
            <Link href="/compliance/audit">Audit mode</Link>
            <span>/</span>
            <strong>{audit.name}</strong>
          </div>
          <div className="page-head audit-page-head">
            <div>
              <p className="eyebrow">Audit workspace</p>
              <h1>{audit.name}</h1>
              <p>
                {audit.sourceLabel ?? "Agent-led review"}
                {projectName ? (
                  <>
                    {" "}
                    · <strong>{projectName}</strong>
                  </>
                ) : (
                  ""
                )}
                . Your agent submits findings through MCP; your team decides what becomes evidence.
              </p>
            </div>
            <span className={`audit-status-large audit-status-${audit.status}`}>
              {audit.status === "completed" ? (
                <CheckCircle2 size={17} />
              ) : audit.status === "failed" ? (
                <ShieldAlert size={17} />
              ) : (
                <Clock3 size={17} />
              )}
              {audit.status}
            </span>
          </div>
          {mcpEndpoint && (
            <section className="card audit-agent-handoff">
              <div className="audit-agent-handoff-icon">
                <Bot size={20} aria-hidden="true" />
              </div>
              <div>
                <p className="eyebrow">Connect the agent</p>
                <h2>Give your agent this project MCP endpoint.</h2>
                <code>{mcpEndpoint}</code>
                <p>
                  Tell it to use <strong>start_audit</strong>, <strong>record_finding</strong>, and{" "}
                  <strong>complete_audit</strong>. Mezair Compliance never receives raw pages, code, or
                  transcripts.
                </p>
              </div>
              <Link className="text-link" href={`/compliance/projects/${audit.projectId}`}>
                Open project connection
              </Link>
            </section>
          )}
          <section className="audit-summary-grid">
            <div className="audit-summary-cell">
              <span>Source</span>
              <strong>{audit.sourceLabel ?? "Agent-led review"}</strong>
            </div>
            <div className="audit-summary-cell">
              <span>Started</span>
              <strong>{audit.createdAt.toLocaleString("en-GB")}</strong>
            </div>
            <div className="audit-summary-cell">
              <span>Findings</span>
              <strong>{audit.findingCount}</strong>
            </div>
            <div className="audit-summary-cell">
              <span>Review rule</span>
              <strong>Human decision required</strong>
            </div>
          </section>
          {audit.status === "failed" ? (
            <section className="card audit-error">
              <h2>The audit workspace is unavailable.</h2>
              <p>{audit.error ?? "Start a new audit workspace and reconnect the agent."}</p>
              {!readOnly && (
                <Link className="button" href="/compliance/audits/new">
                  Start a new audit
                </Link>
              )}
            </section>
          ) : (
            <section className="card audit-findings-panel">
              <div className="section-head">
                <div>
                  <h2>Review findings</h2>
                  <p>
                    Findings are observations, not certification. Accept only what your team is ready to stand
                    behind.
                  </p>
                </div>
                <span className="audit-stamp">SOURCE-CITED · HUMAN REVIEW</span>
              </div>
              <AuditResult
                auditId={audit.id}
                initialFindings={findings}
                readOnly={readOnly}
                projects={projectRows}
                initialProjectId={audit.projectId ?? undefined}
              />
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
