import { visibleAudit } from "@/compliance/lib/project-visibility";
import { desc, eq } from "drizzle-orm";
import Link from "next/link";
import { ArrowRight, Bot, Plus } from "lucide-react";
import { getDb } from "@/compliance/db";
import { audits, projects } from "@/compliance/db/schema";
import { AppHeader } from "@/compliance/components/app-header";
import { AppSidebar } from "@/compliance/components/app-sidebar";
import { requireOrganisation } from "@/compliance/lib/organisation";

export const dynamic = "force-dynamic";

export default async function AuditModePage() {
  const { organisation, readOnly } = await requireOrganisation();
  const rows = await getDb()
    .select({ audit: audits, projectName: projects.name })
    .from(audits)
    .leftJoin(projects, eq(audits.projectId, projects.id))
    .where(visibleAudit(organisation.id))
    .orderBy(desc(audits.createdAt))
    .limit(50);
  return (
    <div className="shell">
      <AppHeader />
      <div className="app-grid">
        <AppSidebar organisationName={organisation.name} active="Audit mode" />
        <main className="main audit-main">
          <div className="page-head">
            <div>
              <p className="eyebrow">Audit mode</p>
              <h1>Your agent explores. Mezair Compliance keeps the record.</h1>
              <p>
                Connect the agent you already use to a project. It can inspect a live service or read a
                documentation pack, then submit source-cited findings for your team to review.
              </p>
            </div>
            {!readOnly && (
              <Link className="button primary" href="/compliance/audits/new">
                <Plus size={16} /> New audit
              </Link>
            )}
          </div>
          <section className="audit-hero card">
            <div className="audit-hero-copy">
              <span className="audit-icon">
                <Bot size={24} aria-hidden="true" />
              </span>
              <h2>The MCP boundary stays clear.</h2>
              <p>
                Mezair Compliance does not browse the target or run an LLM. It gives your agent a
                project-scoped connection, validates what comes back, and keeps review, evidence, and history
                in one place.
              </p>
              {!readOnly && (
                <Link className="text-link" href="/compliance/audits/new">
                  Set up an agent-led audit <ArrowRight size={15} />
                </Link>
              )}
            </div>
            <div className="audit-path" aria-label="Audit path">
              <div>
                <span>01</span>
                <strong>Explore</strong>
                <small>Your agent uses its tools</small>
              </div>
              <div className="path-line" />
              <div>
                <span>02</span>
                <strong>Submit</strong>
                <small>Source-cited findings</small>
              </div>
              <div className="path-line" />
              <div>
                <span>03</span>
                <strong>Review</strong>
                <small>Human decision and evidence</small>
              </div>
            </div>
          </section>
          <section className="card audit-list">
            <div className="section-head">
              <div>
                <h2>Recent audits</h2>
                <p>Keep each agent run and decision trail together.</p>
              </div>
            </div>
            {rows.map(({ audit, projectName }) => (
              <Link href={`/compliance/audits/${audit.id}`} className="list-row" key={audit.id}>
                <div>
                  <strong>{audit.name}</strong>
                  <small>
                    {projectName ?? "Project unavailable"} ·{" "}
                    {audit.sourceLabel ?? audit.targetUrl ?? "Agent-led review"} ·{" "}
                    {audit.createdAt.toLocaleString("en-GB")}
                  </small>
                </div>
                <div className="row-actions">
                  <span className={`badge audit-status-${audit.status}`}>{audit.status}</span>
                  <span className="audit-finding-count">
                    {audit.findingCount} finding{audit.findingCount === 1 ? "" : "s"}
                  </span>
                  <ArrowRight size={16} aria-hidden="true" />
                </div>
              </Link>
            ))}
            {!rows.length && (
              <div className="empty-state">
                <h3>Give your agent a review to run.</h3>
                <p>
                  Create a project-scoped audit workspace, connect the MCP endpoint, and let the agent send
                  back structured findings. Mezair Compliance keeps the source references and human decisions
                  together.
                </p>
                {!readOnly && (
                  <Link className="button primary" href="/compliance/audits/new">
                    Start an audit workspace
                  </Link>
                )}
              </div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}
