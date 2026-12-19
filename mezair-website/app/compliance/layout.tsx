import { complianceDatabaseUrl } from "@/compliance/lib/config";
import { redirect } from "next/navigation";
import { requireOrganisation } from "@/compliance/lib/organisation";
import { hostedConfigured, HostedApiError } from "@/lib/hosted";
import { AuthNotConfigured, BackendNotConfigured } from "@/components/account/not-configured";
import { workosConfigured } from "@/lib/workos-env";
import "./workspace.css";

export const metadata = { title: "Mezair Compliance · Beta", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function ComplianceLayout({ children }: { children: React.ReactNode }) {
  if (!workosConfigured()) return <AuthNotConfigured />;
  if (!hostedConfigured()) return <BackendNotConfigured />;
  if (!complianceDatabaseUrl()) redirect("/account/billing#compliance");
  let readOnly;
  try {
    ({ readOnly } = await requireOrganisation());
  } catch (error) {
    if (error instanceof HostedApiError && error.status === 404) redirect("/account/billing#compliance");
    if (error instanceof Error && ["FORBIDDEN", "UNAUTHENTICATED"].includes(error.message))
      redirect("/account/billing#compliance");
    throw error;
  }
  return (
    <div className="compliance-workspace">
      {readOnly && (
        <aside role="status" className="archive-notice">
          Read-only workspace. You can read projects and export PDFs for 30 days from expiry.{" "}
          <a href="/account/billing#compliance">Renew to make changes</a>
        </aside>
      )}
      {children}
    </div>
  );
}
