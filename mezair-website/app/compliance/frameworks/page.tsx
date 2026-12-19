import Link from "next/link";
import { eq, isNull, or } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { frameworkTemplates, frameworkVersions } from "@/compliance/db/schema";
import { requireOrganisation } from "@/compliance/lib/organisation";
import { AppHeader } from "@/compliance/components/app-header";
import { AppSidebar } from "@/compliance/components/app-sidebar";

export const dynamic = "force-dynamic";

export default async function FrameworksPage() {
  const { organisation, membership } = await requireOrganisation();
  const rows = await getDb()
    .select({ template: frameworkTemplates, version: frameworkVersions })
    .from(frameworkVersions)
    .innerJoin(frameworkTemplates, eq(frameworkVersions.templateId, frameworkTemplates.id))
    .where(
      or(isNull(frameworkTemplates.organisationId), eq(frameworkTemplates.organisationId, organisation.id))
    );
  return (
    <div className="shell">
      <AppHeader />
      <div className="app-grid">
        <AppSidebar organisationName={organisation.name} active="Frameworks" />
        <main className="main">
          <div className="page-head">
            <div>
              <h1>Frameworks</h1>
              <p>
                Projects stay pinned to a published version until an editor reviews and applies an upgrade.
              </p>
            </div>
            {membership.role === "owner" && (
              <Link className="button primary" href="/compliance/frameworks/new">
                New framework
              </Link>
            )}
          </div>
          <section className="card">
            {rows.map(({ template, version }) => (
              <Link className="list-row" href={`/compliance/frameworks/${version.id}`} key={version.id}>
                <div>
                  <strong>
                    {template.name} · v{version.version}
                  </strong>
                  <small>{template.description}</small>
                </div>
                <span className="badge">
                  {version.state}
                  {template.organisationId === null ? " · built in" : ""}
                </span>
              </Link>
            ))}
          </section>
        </main>
      </div>
    </div>
  );
}
