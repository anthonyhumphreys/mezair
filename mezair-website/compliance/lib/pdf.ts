import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { FrameworkDefinition, PackValues } from "@/compliance/lib/framework";

export type PackExportEvidence = {
  id: string;
  category: string;
  sourceLabel: string;
  sourceTimestamp: Date;
  sourceUri?: string | null;
};

export type PackExportInput = {
  projectName: string;
  projectPurpose: string;
  frameworkName: string;
  frameworkVersion: number;
  revision: number;
  definition: FrameworkDefinition;
  values: PackValues;
  reviews: Array<{ sectionKey: string; state: string; reviewedAt?: Date | null; dueAt?: Date | null }>;
  evidence: PackExportEvidence[];
};

function safeText(value: unknown) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[^\x20-\x7E\n]/g, "?");
}

function formatValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "Not recorded";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value) && value.every((item) => typeof item === "string"))
    return value.join(", ") || "Not recorded";
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  return String(value);
}

export function buildPackExportSections(input: PackExportInput) {
  return input.definition.sections.map((section) => {
    const review = input.reviews.find((item) => item.sectionKey === section.key);
    return {
      title: section.title,
      review: review?.state ?? "never_reviewed",
      fields: section.fields.map((field) => ({
        label: field.label,
        value: formatValue(input.values[field.key]),
      })),
    };
  });
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number) {
  const lines: string[] = [];
  for (const paragraph of safeText(text).split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      if (font.widthOfTextAtSize(word, size) <= maxWidth) {
        line = word;
        continue;
      }
      let fragment = "";
      for (const character of word) {
        if (font.widthOfTextAtSize(fragment + character, size) > maxWidth && fragment) {
          lines.push(fragment);
          fragment = character;
        } else {
          fragment += character;
        }
      }
      line = fragment;
    }
    if (line) lines.push(line);
  }
  return lines;
}

export async function createPackPdf(input: PackExportInput) {
  const document = await PDFDocument.create();
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const pageSize: [number, number] = [595, 842];
  const margin = 48;
  const contentWidth = pageSize[0] - margin * 2;
  let page!: PDFPage;
  let y = 0;

  const addPage = () => {
    page = document.addPage(pageSize);
    y = 790;
  };
  addPage();

  const ensureSpace = (height: number) => {
    if (y - height < 70) addPage();
  };

  const drawLines = (
    text: string,
    options: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb>; gap?: number } = {}
  ) => {
    const size = options.size ?? 9;
    const font = options.font ?? regular;
    const gap = options.gap ?? 4;
    const lineHeight = size + gap;
    const lines = wrapText(text, font, size, contentWidth);
    for (const line of lines) {
      ensureSpace(lineHeight);
      page.drawText(line || " ", { x: margin, y, size, font, color: options.color ?? rgb(0.13, 0.18, 0.16) });
      y -= lineHeight;
    }
  };

  drawLines("Mezair Compliance | Project pack", {
    size: 22,
    font: bold,
    color: rgb(0.09, 0.25, 0.2),
    gap: 7,
  });
  drawLines(input.projectName, { size: 16, font: bold, gap: 5 });
  drawLines(input.projectPurpose, { size: 10, color: rgb(0.32, 0.36, 0.34), gap: 4 });
  y -= 8;
  drawLines(`${input.frameworkName} | version ${input.frameworkVersion} | revision ${input.revision}`, {
    size: 10,
    font: bold,
  });
  if (input.values.high_residual_risk === true) {
    y -= 6;
    drawLines("HIGH RESIDUAL RISK: Human escalation is required before processing proceeds.", {
      size: 10,
      font: bold,
      color: rgb(0.7, 0.16, 0.1),
    });
  }
  y -= 12;

  for (const section of buildPackExportSections(input)) {
    ensureSpace(54);
    drawLines(section.title, { size: 14, font: bold, gap: 5 });
    drawLines(`Review state: ${section.review.replaceAll("_", " ")}`, {
      size: 8,
      color: rgb(0.32, 0.36, 0.34),
    });
    y -= 5;
    for (const field of section.fields) {
      ensureSpace(32);
      drawLines(field.label, { size: 9, font: bold, gap: 3 });
      drawLines(field.value, { size: 9, gap: 4 });
      y -= 6;
    }
    y -= 8;
  }

  ensureSpace(70);
  drawLines("Evidence references", { size: 14, font: bold, gap: 6 });
  if (!input.evidence.length) {
    drawLines("No evidence references are attached to this revision.", { size: 9 });
  } else {
    for (const evidence of input.evidence) {
      drawLines(`${evidence.category}: ${evidence.sourceLabel} (${evidence.sourceTimestamp.toISOString()})`, {
        size: 9,
        font: bold,
        gap: 3,
      });
      if (evidence.sourceUri) drawLines(evidence.sourceUri, { size: 8, color: rgb(0.25, 0.32, 0.29) });
      drawLines(`Evidence ID: ${evidence.id}`, { size: 8, color: rgb(0.32, 0.36, 0.34) });
      y -= 5;
    }
  }

  const pages = document.getPages();
  pages.forEach((item, index) => {
    item.drawText(
      safeText(
        `Mezair Compliance | ${input.frameworkName} v${input.frameworkVersion} | revision ${input.revision}`
      ),
      {
        x: margin,
        y: 34,
        size: 8,
        font: regular,
        color: rgb(0.38, 0.42, 0.4),
      }
    );
    item.drawText(`Page ${index + 1} of ${pages.length}`, {
      x: pageSize[0] - margin - 58,
      y: 34,
      size: 8,
      font: regular,
      color: rgb(0.38, 0.42, 0.4),
    });
  });

  return document.save({ useObjectStreams: false });
}
