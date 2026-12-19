import type { FrameworkDefinition } from "@/compliance/lib/framework";

const section = (
  key: string,
  title: string,
  fields: [string, string][]
): FrameworkDefinition["sections"][number] => ({
  key,
  title,
  guidance: `Record the organisation's ${title.toLowerCase()} arrangements and supporting evidence.`,
  reviewIntervalDays: 90,
  fields: fields.map(([fieldKey, label]) => ({
    key: fieldKey,
    label,
    type: "rich_text",
    guidance: "Describe current practice, ownership, gaps and next action.",
    required: true,
    evidenceTypes: ["control", "decision"],
  })),
});

export const securityFramework: FrameworkDefinition = {
  key: "vendor_security_assurance",
  name: "Vendor-neutral security assurance pack",
  description:
    "An evidence-backed assurance record aligned to common security outcomes. It is not ISO or SOC certification.",
  sections: [
    section("governance", "Governance", [
      ["security_ownership", "Security ownership"],
      ["security_policies", "Policies and review"],
    ]),
    section("data_handling", "Data handling", [
      ["data_inventory", "Data inventory"],
      ["classification_retention", "Classification and retention"],
    ]),
    section("access", "Access control", [
      ["identity_controls", "Identity controls"],
      ["privileged_access", "Privileged access"],
    ]),
    section("encryption", "Encryption", [
      ["encryption_transit", "Encryption in transit"],
      ["encryption_rest", "Encryption at rest and key management"],
    ]),
    section("suppliers", "Suppliers", [
      ["supplier_assurance", "Supplier assurance"],
      ["subprocessor_changes", "Subprocessor change control"],
    ]),
    section("change", "Secure change", [
      ["secure_development", "Secure development lifecycle"],
      ["change_approval", "Change approval and separation"],
    ]),
    section("vulnerabilities", "Vulnerabilities", [
      ["vulnerability_management", "Vulnerability management"],
      ["patching", "Patching targets"],
    ]),
    section("monitoring", "Monitoring", [
      ["security_logging", "Security logging"],
      ["detection_response", "Detection and response"],
    ]),
    section("incidents", "Incident response", [
      ["incident_plan", "Incident plan"],
      ["breach_notification", "Breach notification"],
    ]),
    section("resilience", "Resilience", [
      ["backups", "Backups and restoration"],
      ["continuity", "Continuity and recovery"],
    ]),
    section("risk", "Risk management", [
      ["security_risks", "Security risk register"],
      ["risk_treatment", "Risk treatment"],
    ]),
  ],
};
