import { and, eq, isNull, or } from "drizzle-orm";
import { notFound } from "next/navigation";
import { getDb } from "@/compliance/db";
import { frameworkTemplates, frameworkVersions } from "@/compliance/db/schema";
import { frameworkDefinitionSchema } from "@/compliance/lib/framework";
import { requireOrganisationRole } from "@/compliance/lib/organisation";
import { AppHeader } from "@/compliance/components/app-header";
import { AppSidebar } from "@/compliance/components/app-sidebar";
import { FrameworkForm } from "@/compliance/components/framework-form";

export const dynamic = "force-dynamic";

export default async function FrameworkVersionPage({ params }: { params: Promise<{ versionId: string }> }) {
  const { versionId } = await params;
  const { organisation, membership } = await requireOrganisationRole("viewer");
  const [row] = await getDb()
    .select({ template: frameworkTemplates, version: frameworkVersions })
    .from(frameworkVersions)
    .innerJoin(frameworkTemplates, eq(frameworkVersions.templateId, frameworkTemplates.id))
    .where(
      and(
        eq(frameworkVersions.id, versionId),
        or(isNull(frameworkTemplates.organisationId), eq(frameworkTemplates.organisationId, organisation.id))
      )
    )
    .limit(1);
  if (!row) notFound();
  const owned = row.template.organisationId === organisation.id;
  const editable = owned && (membership.role === "owner" || membership.role === "admin");
  return (
    <div className="shell">
      <AppHeader />
      <div className="app-grid">
        <AppSidebar organisationName={organisation.name} active="Frameworks" />
        <main className="main">
          <div className="page-head">
            <div>
              <h1>
                {row.template.name} · version {row.version.version}
              </h1>
              <p>
                {owned
                  ? `${row.version.state} organisation framework`
                  : "Built-in framework. Its definition is read-only."}
              </p>
            </div>
          </div>
          <FrameworkForm
            initial={{
              versionId: row.version.id,
              version: row.version.version,
              state: row.version.state,
              name: row.template.name,
              key: row.template.key,
              description: row.template.description,
              definition: frameworkDefinitionSchema.parse(row.version.definition),
              editable,
            }}
          />
        </main>
      </div>
    </div>
  );
}
