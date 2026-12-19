import { and, asc, eq, isNull } from "drizzle-orm";
import Link from "next/link";
import { currentUser } from "@/lib/auth";
import { AppHeader } from "@/compliance/components/app-header";
import { ProjectForm } from "@/compliance/components/project-form";
import { getDb } from "@/compliance/db";
import { projects } from "@/compliance/db/schema";
import { desktopRequest } from "@/compliance/lib/desktop-auth";
import { requireOrganisation } from "@/compliance/lib/organisation";

export const metadata = { referrer: "same-origin" as const };

export default async function Connect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const request = desktopRequest.safeParse(params);
  if (!request.success)
    return <p>Open Compliance in Mezair Desktop and choose Connect project to start again.</p>;
  const { organisation, readOnly } = await requireOrganisation();
  const user = await currentUser();
  const options = await getDb()
    .select({ id: projects.id, name: projects.name, purpose: projects.purpose })
    .from(projects)
    .where(and(eq(projects.organisationId, organisation.id), isNull(projects.deletedAt)))
    .orderBy(asc(projects.name));
  return (
    <div className="shell">
      <AppHeader />
      <main className="main desktop-consent">
        <div className="page-head">
          <div>
            <h1>Connect Mezair Desktop</h1>
            <p>
              {user?.email} · {organisation.name} ·{" "}
              <Link className="text-link" href="/compliance/settings" target="_blank" rel="noreferrer">
                Workspace settings
              </Link>
            </p>
          </div>
        </div>
        <p>
          Choose a project for this computer. Desktop can read its packs, evidence and findings, export PDFs
          and make changes when your account has edit access. Access lasts 30 days. You can revoke it from the
          project.
        </p>
        <p className="muted">Continue only if you started this connection on this computer.</p>
        {!!options.length && (
          <form
            key={options.find((item) => item.id === params.selected)?.id ?? "select"}
            className="card"
            action="/api/compliance/desktop/authorize"
            method="post"
          >
            <div className="card-body">
              {Object.entries(request.data).map(([name, value]) => (
                <input key={name} type="hidden" name={name} value={value} />
              ))}
              <label>
                <strong>Project</strong>
                <select
                  name="projectId"
                  className="field"
                  required
                  defaultValue={options.find((item) => item.id === params.selected)?.id ?? ""}
                >
                  <option value="" disabled>
                    Select a project
                  </option>
                  {options.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.purpose.slice(0, 60)}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className="button primary">
                Allow Desktop access
              </button>
            </div>
          </form>
        )}
        {!readOnly && (
          <details open={!options.length}>
            <summary>Create a project in {organisation.name}</summary>
            <ProjectForm workspaceId={organisation.id} connecting />
          </details>
        )}
      </main>
    </div>
  );
}
