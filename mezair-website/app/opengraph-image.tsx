import { cardContentType, cardSize, renderCard } from "./_og/card";

export const alt = "Mezair, an open-source desktop app for Codex, Claude Code, Grok Build, Devin and other coding agents, with a screenshot of a finished Codex run.";
export const size = cardSize;
export const contentType = cardContentType;

export default function Image() {
  return renderCard({
    theme: "marketing",
    title: "One app.\nAll the\nhorsepower.",
    description: "A free desktop app for coding agents. Run jobs across your machines with Sync & Mesh.",
    label: "mezair.dev",
    facts: ["Free", "MIT", "macOS · Windows · Linux"],
    image: { file: "desktop.jpg", width: 1400, height: 875, top: 150 }
  });
}
