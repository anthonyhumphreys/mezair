import { asc, and, eq, isNull } from "drizzle-orm";
import Link from "next/link";
import { getDb } from "@/compliance/db";
import { projects } from "@/compliance/db/schema";
import { AppHeader } from "@/compliance/components/app-header";
import { AppSidebar } from "@/compliance/components/app-sidebar";
import { AuditWorkspace } from "@/compliance/components/audit-workspace";
import { requireOrganisationRole } from "@/compliance/lib/organisation";

export const dynamic = "force-dynamic";

export default async function NewAuditPage() {
  const { organisation } = await requireOrganisationRole("editor");
  const projectRows = await getDb()
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.organisationId, organisation.id), isNull(projects.deletedAt)))
    .orderBy(asc(projects.name));
  return (
    <div className="shell">
      <AppHeader />
      <div className="app-grid">
        <AppSidebar organisationName={organisation.name} active="Audit mode" />
        <main className="main audit-main">
          <div className="breadcrumb">
            <Link href="/compliance/audit">Audit mode</Link>
            <span>/</span>
            <strong>New audit</strong>
          </div>
          <div className="page-head audit-page-head">
            <div>
              <p className="eyebrow">Audit mode</p>
              <h1>Let your agent do the exploring.</h1>
              <p>
                Mezair Compliance gives the agent a project-scoped MCP connection, then gives your team a calm
                place to review what it found. No code access or server-side crawler required.
              </p>
            </div>
          </div>
          <section className="card audit-panel">
            <div className="section-head">
              <div>
                <h2>Set up the review workspace</h2>
                <p>Tell the agent what it is looking at, then connect it to the project MCP endpoint.</p>
              </div>
              <span className="audit-stamp">AGENT → FINDING → REVIEW</span>
            </div>
            <AuditWorkspace projects={projectRows} />
          </section>
        </main>
      </div>
    </div>
  );
}
