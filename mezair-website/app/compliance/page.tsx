import { ArrowRight, Plus } from "lucide-react";
import Link from "next/link";
import { eq } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { projects as projectTable } from "@/compliance/db/schema";
import { requireOrganisation } from "@/compliance/lib/organisation";
import { AppHeader } from "@/compliance/components/app-header";
import { AppSidebar } from "@/compliance/components/app-sidebar";

export const dynamic = "force-dynamic";
export default async function Dashboard() {
  const { organisation, readOnly } = await requireOrganisation();
  const projects = await getDb()
    .select()
    .from(projectTable)
    .where(eq(projectTable.organisationId, organisation.id));
  const activeProjects = projects.filter((project) => !project.deletedAt);
  return (
    <div className="shell">
      <AppHeader />
      <div className="app-grid">
        <AppSidebar organisationName={organisation.name} />
        <main className="main">
          <div className="page-head">
            <div>
              <h1>Overview</h1>
            </div>
            {!readOnly && (
              <Link href="/compliance/projects/new" className="button primary">
                <Plus size={16} /> New project
              </Link>
            )}
          </div>
          <section className="metrics" aria-label="Account summary">
            <div className="metric">
              <span>Active projects</span>
              <strong>{activeProjects.length}</strong>
            </div>
            <div className="metric">
              <span>Plan status</span>
              <strong style={{ textTransform: "capitalize" }}>{organisation.entitlement}</strong>
            </div>
            <div className="metric">
              <span>MCP write events</span>
              <strong>{organisation.mcpWriteCount}</strong>
            </div>
            <div className="metric">
              <span>PDF exports</span>
              <strong>{organisation.exportCount}</strong>
            </div>
          </section>
          <section className="card">
            <div className="section-head">
              <h2>Projects</h2>
              <Link href="/compliance/projects">
                View all <ArrowRight size={14} style={{ display: "inline" }} />
              </Link>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="project-table">
                <thead>
                  <tr>
                    <th>Project</th>
                    <th>Purpose</th>
                    <th>Created</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {activeProjects.map((project) => (
                    <tr key={project.id}>
                      <td className="project-name">
                        <Link href={`/compliance/projects/${project.id}`}>
                          <strong>{project.name}</strong>
                        </Link>
                      </td>
                      <td>{project.purpose}</td>
                      <td>{project.createdAt.toLocaleDateString("en-GB")}</td>
                      <td>
                        <span className="badge">Active</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!activeProjects.length && (
                <div className="empty-state">
                  <h3>Create your first project</h3>
                  <p>Choose the frameworks you need and get a project-specific MCP connection URL.</p>
                  {!readOnly && (
                    <Link className="button primary" href="/compliance/projects/new">
                      Create project
                    </Link>
                  )}
                </div>
              )}
            </div>
          </section>
          {activeProjects.length > 0 && (
            <section className="card notice">
              <div>
                <strong>Agent connections</strong>
                <p>Open a project to copy its MCP URL and connect Codex, Claude Code, or Cursor.</p>
              </div>
              <Link className="button" href="/compliance/projects">
                Open projects
              </Link>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
