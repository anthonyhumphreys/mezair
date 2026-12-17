import type { FrameworkDefinition } from "@/compliance/lib/framework";

export const dpiaFramework: FrameworkDefinition = {
  key: "ico_dpia",
  name: "ICO-aligned DPIA",
  description: "A living assessment of data protection risks. This is not legal advice.",
  sections: [
    {
      key: "screening",
      title: "Screening",
      guidance: "Explain why a DPIA is or is not required.",
      reviewIntervalDays: 90,
      fields: [
        {
          key: "processing_summary",
          label: "Processing summary",
          type: "rich_text",
          guidance: "Describe the proposed processing.",
          required: true,
          evidenceTypes: ["decision", "data_flow"]
        },
        {
          key: "high_risk_likely",
          label: "High risk likely?",
          type: "boolean",
          guidance: "Consider scale, sensitivity and vulnerable people.",
          required: true,
          evidenceTypes: ["risk"]
        }
      ]
    },
    {
      key: "processing",
      title: "Processing",
      guidance: "Document scope, context and purposes.",
      reviewIntervalDays: 90,
      fields: [
        {
          key: "data_categories",
          label: "Personal data categories",
          type: "multi_select",
          guidance: "Select all that apply.",
          required: true,
          options: [
            "Identity",
            "Contact",
            "Financial",
            "Health",
            "Children",
            "Special category",
            "Criminal offence"
          ],
          evidenceTypes: ["data_flow"]
        },
        {
          key: "data_subjects",
          label: "People affected",
          type: "text",
          guidance: "Identify groups and vulnerabilities.",
          required: true,
          evidenceTypes: ["data_flow"]
        },
        {
          key: "purpose_and_outcomes",
          label: "Purpose and intended outcomes",
          type: "rich_text",
          guidance: "Be specific and measurable.",
          required: true,
          evidenceTypes: ["decision"]
        }
      ]
    },
    {
      key: "consultation",
      title: "Consultation",
      guidance: "Record consultation with relevant people.",
      reviewIntervalDays: 180,
      fields: [
        {
          key: "consultation_completed",
          label: "Consultation completed?",
          type: "boolean",
          guidance: "Include data subjects where appropriate.",
          required: true,
          evidenceTypes: ["decision"]
        },
        {
          key: "consultation_notes",
          label: "Consultation findings",
          type: "rich_text",
          guidance: "Record outcomes or justify why consultation was not appropriate.",
          required: true,
          evidenceTypes: ["decision"],
          condition: { field: "consultation_completed", operator: "equals", value: true }
        }
      ]
    },
    {
      key: "necessity",
      title: "Necessity and proportionality",
      guidance: "Test lawful basis, minimisation and safeguards.",
      reviewIntervalDays: 90,
      fields: [
        {
          key: "lawful_basis",
          label: "Lawful basis",
          type: "single_select",
          guidance: "Record the Article 6 basis.",
          required: true,
          options: [
            "Consent",
            "Contract",
            "Legal obligation",
            "Vital interests",
            "Public task",
            "Legitimate interests"
          ],
          evidenceTypes: ["decision"]
        },
        {
          key: "minimisation",
          label: "Data minimisation",
          type: "rich_text",
          guidance: "Explain why each data category is necessary.",
          required: true,
          evidenceTypes: ["control"]
        },
        {
          key: "retention",
          label: "Retention and deletion",
          type: "rich_text",
          guidance: "State periods and enforcement.",
          required: true,
          evidenceTypes: ["control"]
        }
      ]
    },
    {
      key: "risks",
      title: "Risks and mitigations",
      guidance: "Assess likelihood, severity and residual risk.",
      reviewIntervalDays: 30,
      fields: [
        {
          key: "risk_register",
          label: "Risk register",
          type: "risk",
          guidance: "Include owners and residual ratings.",
          required: true,
          evidenceTypes: ["risk", "control"]
        },
        {
          key: "high_residual_risk",
          label: "Unmitigated high residual risk?",
          type: "boolean",
          guidance:
            "High residual risk requires human escalation and may require ICO consultation before processing.",
          required: true,
          evidenceTypes: ["risk"]
        }
      ]
    },
    {
      key: "signoff",
      title: "Sign-off",
      guidance: "Record accountable approval and review date.",
      reviewIntervalDays: 90,
      fields: [
        {
          key: "dpo_advice",
          label: "DPO advice",
          type: "rich_text",
          guidance: "Record advice and any disagreement.",
          required: false,
          evidenceTypes: ["decision"]
        },
        {
          key: "approved_by",
          label: "Approved by",
          type: "person",
          guidance: "The accountable decision maker.",
          required: true,
          evidenceTypes: ["decision"]
        },
        {
          key: "next_review",
          label: "Next review",
          type: "date",
          guidance: "Review when processing changes and by this date.",
          required: true,
          evidenceTypes: []
        }
      ]
    }
  ]
};
