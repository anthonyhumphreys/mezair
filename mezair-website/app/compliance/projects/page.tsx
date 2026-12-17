import Link from "next/link";
import { eq } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { projects } from "@/compliance/db/schema";
import { requireOrganisation } from "@/compliance/lib/organisation";
import { AppHeader } from "@/compliance/components/app-header";
import { AppSidebar } from "@/compliance/components/app-sidebar";
import { RestoreProjectButton } from "@/compliance/components/project-actions";

export const dynamic = "force-dynamic";
export default async function ProjectsPage() {
  const { organisation, membership, readOnly } = await requireOrganisation();
  const rows = await getDb().select().from(projects).where(eq(projects.organisationId, organisation.id));
  return (
    <div className="shell">
      <AppHeader />
      <div className="app-grid">
        <AppSidebar organisationName={organisation.name} active="Projects" />
        <main className="main">
          <div className="page-head">
            <div>
              <h1>Projects</h1>
              <p>
                Each project has its own framework versions, evidence history, pack revisions, and MCP URL.
              </p>
            </div>
            {!readOnly && (
              <Link className="button primary" href="/compliance/projects/new">
                New project
              </Link>
            )}
          </div>
          <section className="card">
            {rows.map((project) =>
              project.deletedAt ? (
                <div key={project.id} className="list-row">
                  <div>
                    <strong>{project.name}</strong>
                    <small>
                      {project.purpose} · purges {project.purgeAfter?.toLocaleDateString("en-GB")}
                    </small>
                  </div>
                  <div className="row-actions">
                    <span className="badge">Pending deletion</span>
                    {membership.role === "owner" && <RestoreProjectButton projectId={project.id} />}
                  </div>
                </div>
              ) : (
                <Link href={`/compliance/projects/${project.id}`} key={project.id} className="list-row">
                  <div>
                    <strong>{project.name}</strong>
                    <small>{project.purpose}</small>
                  </div>
                  <span className="badge">Active</span>
                </Link>
              )
            )}
            {!rows.length && (
              <div className="empty-state">
                <h3>Create your first project</h3>
                <p>
                  Select one or more published framework versions and add a short description of the work.
                </p>
                {!readOnly && (
                  <Link className="button primary" href="/compliance/projects/new">
                    Create project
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
