import { activeProject } from "@/compliance/lib/project-visibility";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { evidenceEvents, projects } from "@/compliance/db/schema";
import { requireOrganisation } from "@/compliance/lib/organisation";
import { AppHeader } from "@/compliance/components/app-header";
import { AppSidebar } from "@/compliance/components/app-sidebar";
export const dynamic = "force-dynamic";
export default async function EvidencePage() {
  const { organisation } = await requireOrganisation();
  const rows = await getDb()
    .select({ event: evidenceEvents, project: projects })
    .from(evidenceEvents)
    .innerJoin(projects, eq(evidenceEvents.projectId, projects.id))
    .where(activeProject(organisation.id))
    .orderBy(desc(evidenceEvents.createdAt))
    .limit(100);
  return (
    <div className="shell">
      <AppHeader />
      <div className="app-grid">
        <AppSidebar organisationName={organisation.name} active="Evidence" />
        <main className="main">
          <div className="page-head">
            <div>
              <h1>Evidence</h1>
              <p>
                Structured decisions, data flows, vendors, controls, risks, and workflow changes recorded
                against your projects.
              </p>
            </div>
          </div>
          <section className="card">
            {rows.map(({ event, project }) => (
              <div className="list-row" key={event.id}>
                <div>
                  <strong>
                    {event.category} · {project.name}
                  </strong>
                  <small>
                    {event.sourceLabel} · {event.sourceTimestamp.toLocaleString("en-GB")}
                  </small>
                </div>
                <span className="badge">{event.supersededById ? "Superseded" : "Current"}</span>
              </div>
            ))}
            {!rows.length && (
              <div className="empty-state">
                <h3>No evidence recorded</h3>
                <p>
                  Evidence appears here after an editor or connected agent records a structured project event.
                </p>
              </div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}
