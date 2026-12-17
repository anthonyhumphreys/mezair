import { deploymentVariable } from "@/lib/deployment-env.js";

export function complianceDatabaseUrl() {
  return deploymentVariable("COMPLIANCE_DATABASE_URL", "COMPLIANCE_DATABASE_URL");
}
