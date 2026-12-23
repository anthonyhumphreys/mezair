import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Mezair",
    short_name: "Mezair",
    description:
      "Run Codex, Claude Code, Grok Build, Devin and more in one free desktop app. Connect Azure AI Foundry and put your other machines to work with Sync & Mesh.",
    start_url: "/",
    display: "browser",
    background_color: "#ff8a2a",
    theme_color: "#ff8a2a",
    icons: [
      { src: "/mezair-mark.svg", type: "image/svg+xml", sizes: "any" },
      { src: "/mezair-icon.png", type: "image/png", sizes: "512x512" }
    ]
  };
}
