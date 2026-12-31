import Link from "next/link";
import { requireOrganisation } from "@/compliance/lib/organisation";
import { AppHeader } from "@/compliance/components/app-header";
import { AppSidebar } from "@/compliance/components/app-sidebar";
import { selectComplianceWorkspace } from "@/app/account/compliance-actions";

export default async function Settings() {
  const { organisation, membership, billing } = await requireOrganisation();
  return (
    <div className="shell">
      <AppHeader />
      <div className="app-grid">
        <AppSidebar organisationName={organisation.name} active="Settings" />
        <main className="main">
          <div className="page-head">
            <h1>Workspace settings</h1>
          </div>
          <section className="card">
            <div className="card-body">
              <h2>
                {organisation.name} · {membership.role}
              </h2>
              <p>
                Personal projects stay private. Everyone with a funded seat in the selected team can edit its
                projects.
              </p>
              <form action={selectComplianceWorkspace} className="actions">
                <button className="button" name="workspace" value="">
                  Personal
                </button>
                {billing.complianceTeamId && (
                  <button className="button" name="workspace" value={"team:" + billing.complianceTeamId}>
                    {billing.teamSponsorship?.organizationName ?? "Team"}
                  </button>
                )}
              </form>
            </div>
          </section>
          <Link className="button" href="/account/organizations">
            Manage team
          </Link>{" "}
          <Link className="button" href="/account/billing">
            Manage subscription
          </Link>
        </main>
      </div>
    </div>
  );
}
