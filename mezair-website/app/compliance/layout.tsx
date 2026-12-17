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
  if (!process.env.COMPLIANCE_DATABASE_URL) redirect("/account/billing#compliance");
  try {
    await requireOrganisation();
  } catch (error) {
    if (error instanceof HostedApiError && error.status === 404) redirect("/account/billing#compliance");
    if (error instanceof Error && ["FORBIDDEN", "UNAUTHENTICATED"].includes(error.message))
      redirect("/account/billing#compliance");
    throw error;
  }
  return <div className="compliance-workspace">{children}</div>;
}
