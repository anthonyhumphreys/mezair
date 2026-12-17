import { requireOrganisationRole } from "@/compliance/lib/organisation";
import { AppHeader } from "@/compliance/components/app-header";
import { FrameworkForm } from "@/compliance/components/framework-form";
export default async function NewFrameworkPage() {
  const { organisation } = await requireOrganisationRole("admin");
  return (
    <div className="shell">
      <AppHeader />
      <main className="main" style={{ margin: "0 auto", maxWidth: 900 }}>
        <div className="page-head">
          <div>
            <h1>Create framework draft in {organisation.name}</h1>
            <p>
              Define the sections, fields, evidence requirements, conditions, and review intervals. Validation
              runs before publication.
            </p>
          </div>
        </div>
        <FrameworkForm workspaceId={organisation.id} />
      </main>
    </div>
  );
}
