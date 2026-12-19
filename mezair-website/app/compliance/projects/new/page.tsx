import { requireOrganisationRole } from "@/compliance/lib/organisation";
import { AppHeader } from "@/compliance/components/app-header";
import { ProjectForm } from "@/compliance/components/project-form";

export default async function NewProjectPage() {
  const { organisation } = await requireOrganisationRole("editor");
  return (
    <div className="shell">
      <AppHeader />
      <main className="main" style={{ margin: "0 auto" }}>
        <div className="page-head">
          <div>
            <h1>Create project in {organisation.name}</h1>
            <p>Describe the work and select the framework versions this project will use.</p>
          </div>
        </div>
        <ProjectForm workspaceId={organisation.id} />
      </main>
    </div>
  );
}
