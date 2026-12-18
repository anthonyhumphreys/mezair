import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { dpiaFramework } from "@/compliance/frameworks/dpia";
import { buildPackExportSections, createPackPdf, type PackExportInput } from "./pdf";

function input(): PackExportInput {
  return {
    projectName: "Customer portal",
    projectPurpose: "Handle account requests",
    frameworkName: dpiaFramework.name,
    frameworkVersion: 1,
    revision: 4,
    definition: dpiaFramework,
    values: Object.fromEntries(
      dpiaFramework.sections.flatMap((section) =>
        section.fields.map((field) => [field.key, `${field.label} value`])
      )
    ),
    reviews: [],
    evidence: [],
  };
}

describe("pack PDF export", () => {
  it("exports non-Latin framework names in the heading and footer", async () => {
    const pdf = await PDFDocument.load(await createPackPdf({ ...input(), frameworkName: "顧客データ" }));
    expect(pdf.getPageCount()).toBeGreaterThan(0);
  });
  it("includes every defined field without a character or line cap", () => {
    const exportInput = input();
    const sections = buildPackExportSections(exportInput);
    expect(sections.flatMap((section) => section.fields)).toHaveLength(
      dpiaFramework.sections.flatMap((section) => section.fields).length
    );
    expect(sections.at(-1)?.fields.at(-1)?.label).toBe("Next review");
  });
  it("creates additional pages for long complete packs", async () => {
    const exportInput = input();
    exportInput.values = Object.fromEntries(
      Object.keys(exportInput.values).map((key) => [key, "Evidence-backed statement ".repeat(180)])
    );
    const bytes = await createPackPdf(exportInput);
    const document = await PDFDocument.load(bytes);
    expect(document.getPageCount()).toBeGreaterThan(2);
  });
});
