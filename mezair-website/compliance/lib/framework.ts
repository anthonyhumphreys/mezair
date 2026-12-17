import { z } from "zod";

export const fieldTypeSchema = z.enum([
  "text",
  "rich_text",
  "boolean",
  "single_select",
  "multi_select",
  "number",
  "date",
  "url",
  "person",
  "table",
  "risk",
  "control_status",
  "evidence_reference",
]);
export type FieldType = z.infer<typeof fieldTypeSchema>;

const conditionSchema = z.object({
  field: z.string().min(1),
  operator: z.enum(["equals", "not_equals", "includes", "exists"]),
  value: z.unknown().optional(),
});
export const fieldSchema = z.object({
  key: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .max(80),
  label: z.string().min(1).max(160),
  type: fieldTypeSchema,
  guidance: z.string().max(2000).default(""),
  required: z.boolean().default(false),
  options: z.array(z.string().min(1).max(160)).max(100).optional(),
  evidenceTypes: z.array(z.string().min(1).max(80)).max(50).default([]),
  condition: conditionSchema.optional(),
});
export const sectionSchema = z.object({
  key: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .max(80),
  title: z.string().min(1).max(160),
  guidance: z.string().max(4000),
  reviewIntervalDays: z.number().int().positive().max(3650),
  fields: z.array(fieldSchema).min(1).max(200),
});
export const frameworkDefinitionSchema = z
  .object({
    key: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/)
      .max(80),
    name: z.string().min(2).max(160),
    description: z.string().min(10).max(2000),
    sections: z.array(sectionSchema).min(1).max(100),
  })
  .superRefine((definition, ctx) => {
    const sectionKeys = new Set<string>();
    const fieldKeys = new Set<string>();
    for (const section of definition.sections) {
      if (sectionKeys.has(section.key))
        ctx.addIssue({ code: "custom", message: `Duplicate section key: ${section.key}` });
      sectionKeys.add(section.key);
      for (const field of section.fields) {
        if (fieldKeys.has(field.key))
          ctx.addIssue({ code: "custom", message: `Duplicate field key: ${field.key}` });
        fieldKeys.add(field.key);
      }
    }
    for (const section of definition.sections)
      for (const field of section.fields) {
        if (field.condition && !fieldKeys.has(field.condition.field))
          ctx.addIssue({ code: "custom", message: `Unknown condition field: ${field.condition.field}` });
        if (["single_select", "multi_select"].includes(field.type) && !field.options?.length)
          ctx.addIssue({ code: "custom", message: `${field.key} requires options` });
      }
  });

export type FrameworkDefinition = z.infer<typeof frameworkDefinitionSchema>;
export type FrameworkField = FrameworkDefinition["sections"][number]["fields"][number];
export type PackValues = Record<string, unknown>;

export function conditionMatches(condition: z.infer<typeof conditionSchema> | undefined, values: PackValues) {
  if (!condition) return true;
  const actual = values[condition.field];
  if (condition.operator === "exists") return actual !== undefined && actual !== null && actual !== "";
  if (condition.operator === "equals") return actual === condition.value;
  if (condition.operator === "not_equals") return actual !== condition.value;
  return Array.isArray(actual) && actual.includes(condition.value);
}

function isFilled(value: unknown) {
  return value !== undefined && value !== null && value !== "" && (!Array.isArray(value) || value.length > 0);
}

export function getMissingRequiredFields(definition: FrameworkDefinition, values: PackValues) {
  return definition.sections.flatMap((section) =>
    section.fields
      .filter(
        (field) => field.required && conditionMatches(field.condition, values) && !isFilled(values[field.key])
      )
      .map((field) => ({ sectionKey: section.key, fieldKey: field.key, label: field.label }))
  );
}

export function calculateCompleteness(definition: FrameworkDefinition, values: PackValues) {
  const visibleRequired = definition.sections
    .flatMap((section) => section.fields)
    .filter((field) => field.required && conditionMatches(field.condition, values));
  const complete = visibleRequired.filter((field) => isFilled(values[field.key])).length;
  return {
    complete,
    required: visibleRequired.length,
    percentage: visibleRequired.length ? Math.round((complete / visibleRequired.length) * 100) : 100,
  };
}

export function calculateReviewState(input: {
  reviewedRevision?: number;
  currentRevision: number;
  dueAt?: Date;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  if (input.reviewedRevision === undefined) return "never_reviewed" as const;
  if (input.dueAt && input.dueAt < now) return "overdue" as const;
  if (input.reviewedRevision < input.currentRevision) return "changed_since_review" as const;
  return "reviewed" as const;
}

export function diffFrameworks(from: FrameworkDefinition, to: FrameworkDefinition) {
  const oldFields = new Map(from.sections.flatMap((s) => s.fields).map((f) => [f.key, f]));
  const nextFields = new Map(to.sections.flatMap((s) => s.fields).map((f) => [f.key, f]));
  return {
    added: [...nextFields.keys()].filter((key) => !oldFields.has(key)),
    removed: [...oldFields.keys()].filter((key) => !nextFields.has(key)),
    incompatible: [...nextFields.entries()]
      .filter(([key, field]) => oldFields.has(key) && oldFields.get(key)?.type !== field.type)
      .map(([key]) => key),
  };
}

export const patchPackInput = z.object({
  baseRevision: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(8).max(200),
  patches: z.array(z.object({ field: z.string(), value: z.unknown() })).max(100),
  evidenceIds: z.array(z.string().uuid()).max(100).default([]),
  rationale: z.string().min(3).max(2000),
});

export function validateFieldValue(field: FrameworkField, value: unknown) {
  if (value === null || value === "") return value;

  const stringValue = z.string().max(20_000);
  switch (field.type) {
    case "boolean":
      return z.boolean().parse(value);
    case "number":
      return z.number().finite().parse(value);
    case "date":
      return z.iso.date().parse(value);
    case "url":
      return z.string().url().max(2000).parse(value);
    case "control_status":
      return z.enum(field.options ?? ["not_started", "planned", "implemented", "verified"]).parse(value);
    case "single_select":
      return z.enum(field.options ?? []).parse(value);
    case "multi_select":
      return [
        ...new Set(
          z
            .array(z.enum(field.options ?? []))
            .max(100)
            .parse(value)
        ),
      ];
    case "table":
    case "risk":
      return z.array(z.record(z.string(), z.unknown())).max(200).parse(value);
    case "evidence_reference":
      return z.array(z.string().uuid()).max(100).parse(value);
    default:
      return stringValue.parse(value);
  }
}

/** Validate inline evidence references against the same project as revision links. */
export function referencedEvidence(definition: FrameworkDefinition, values: PackValues, links: string[]) {
  const ids = new Set(links);
  for (const section of definition.sections) {
    for (const field of section.fields) {
      const value = values[field.key];
      if (field.type === "evidence_reference" && Array.isArray(value)) for (const id of value) ids.add(id);
    }
  }
  return z
    .array(z.string().uuid())
    .max(100)
    .parse([...ids]);
}

export function applyPackPatch(
  definition: FrameworkDefinition,
  values: PackValues,
  patches: z.infer<typeof patchPackInput>["patches"]
) {
  const known = new Map(
    definition.sections.flatMap((section) => section.fields).map((field) => [field.key, field])
  );
  const next = { ...values };
  for (const patch of patches) {
    const field = known.get(patch.field);
    if (!field) throw new Error("UNKNOWN_FIELD");
    next[patch.field] = validateFieldValue(field, patch.value);
  }
  for (const field of known.values())
    if (!conditionMatches(field.condition, next) && field.key in next) delete next[field.key];
  return next;
}
