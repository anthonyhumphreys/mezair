import { describe, expect, it } from "vitest";
import { dpiaFramework } from "../frameworks/dpia";
import {
  applyPackPatch,
  calculateCompleteness,
  calculateReviewState,
  conditionMatches,
  diffFrameworks,
  frameworkDefinitionSchema,
  validateFieldValue,
  referencedEvidence,
} from "./framework";

describe("framework engine", () => {
  it("accepts the first-party DPIA definition", () =>
    expect(frameworkDefinitionSchema.parse(dpiaFramework)).toEqual(dpiaFramework));
  it("rejects duplicate field keys", () => {
    const copy = structuredClone(dpiaFramework);
    copy.sections[1].fields[0].key = copy.sections[0].fields[0].key;
    expect(() => frameworkDefinitionSchema.parse(copy)).toThrow(/Duplicate field key/);
  });
  it("evaluates declarative conditions", () => {
    const condition = { field: "enabled", operator: "equals" as const, value: true };
    expect(conditionMatches(condition, { enabled: true })).toBe(true);
    expect(conditionMatches(condition, { enabled: false })).toBe(false);
  });
  it("only counts visible required fields", () => {
    const values = { processing_summary: "Customer portal", high_risk_likely: false };
    const result = calculateCompleteness(dpiaFramework, values);
    expect(result.complete).toBe(2);
    expect(result.required).toBeGreaterThan(result.complete);
  });
  it("removes values whose condition becomes false", () => {
    const result = applyPackPatch(
      dpiaFramework,
      { consultation_completed: true, consultation_notes: "Interviewed users" },
      [{ field: "consultation_completed", value: false }]
    );
    expect(result).not.toHaveProperty("consultation_notes");
  });
  it("reports upgrade compatibility", () => {
    const next = structuredClone(dpiaFramework);
    next.sections[0].fields.push({
      key: "new_field",
      label: "New",
      type: "text",
      guidance: "",
      required: false,
      evidenceTypes: [],
    });
    next.sections[0].fields[0].type = "boolean";
    expect(diffFrameworks(dpiaFramework, next)).toEqual({
      added: ["new_field"],
      removed: [],
      incompatible: ["processing_summary"],
    });
  });
  it("validates typed values instead of accepting string lookalikes", () => {
    const booleanField = dpiaFramework.sections[0].fields[1];
    const selectField = dpiaFramework.sections[3].fields[0];
    expect(validateFieldValue(booleanField, true)).toBe(true);
    expect(() => validateFieldValue(booleanField, "true")).toThrow();
    expect(validateFieldValue(selectField, "Contract")).toBe("Contract");
    expect(() => validateFieldValue(selectField, "Whatever")).toThrow();
  });
  it("validates calendar dates, control statuses and multiple-choice options", () => {
    const field = dpiaFramework.sections[0].fields[0];
    expect(() => validateFieldValue({ ...field, type: "date" }, "2026-02-29")).toThrow();
    expect(validateFieldValue({ ...field, type: "date" }, "2028-02-29")).toBe("2028-02-29");
    expect(() => validateFieldValue({ ...field, type: "control_status" }, "unknown")).toThrow();
    expect(validateFieldValue({ ...field, type: "control_status" }, "verified")).toBe("verified");
    const choices = { ...field, type: "multi_select" as const, options: ["A", "B"] };
    expect(validateFieldValue(choices, ["A", "A"])).toEqual(["A"]);
    expect(() => validateFieldValue(choices, ["other"])).toThrow();
  });
  it("checks embedded references as well as explicit links, without counting arbitrary strings", () => {
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const copy = structuredClone(dpiaFramework);
    copy.sections[0].fields[0].type = "evidence_reference";
    expect(
      referencedEvidence(copy, { processing_summary: [first, second], unrelated: ["not a link"] }, [first])
    ).toEqual([first, second]);
  });
  it("rejects fields that are not in the pinned definition", () => {
    expect(() => applyPackPatch(dpiaFramework, {}, [{ field: "made_up", value: "value" }])).toThrow(
      "UNKNOWN_FIELD"
    );
  });
});

describe("review state", () => {
  const now = new Date("2026-07-21T12:00:00Z");
  it("distinguishes unreviewed, changed, overdue and current", () => {
    expect(calculateReviewState({ currentRevision: 1, now })).toBe("never_reviewed");
    expect(calculateReviewState({ reviewedRevision: 1, currentRevision: 2, now })).toBe(
      "changed_since_review"
    );
    expect(
      calculateReviewState({ reviewedRevision: 2, currentRevision: 2, dueAt: new Date("2026-07-20"), now })
    ).toBe("overdue");
    expect(
      calculateReviewState({ reviewedRevision: 2, currentRevision: 2, dueAt: new Date("2026-08-20"), now })
    ).toBe("reviewed");
  });
});
