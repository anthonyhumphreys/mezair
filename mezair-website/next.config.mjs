import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configureWorkosEnvironment, validateDeploymentEnvironment } from "./lib/deployment-env.js";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

// Resolve scoped values before Next inlines the WorkOS redirect URI. Secrets
// are assigned only to process.env; they are never added to Next's `env` config.
validateDeploymentEnvironment();
configureWorkosEnvironment();

// Website analytics may only name pages we publish, so a mistyped docs address is never sent.
const docsSlugs = readdirSync(path.join(projectRoot, "content/docs"), { recursive: true })
  .map(String)
  .filter((file) => file.endsWith(".md"))
  .map((file) => file.slice(0, -3).replaceAll(path.sep, "/"));

/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingRoot: path.resolve(projectRoot, ".."),
  turbopack: { root: path.resolve(projectRoot, "..") },
  env: { DOCS_SLUGS: docsSlugs.join(" ") },
  reactStrictMode: true,
  // Dev only: lets local preview proxies on 127.0.0.1 load HMR and dev chunks, so pages hydrate.
  allowedDevOrigins: ["127.0.0.1"],
  async headers() {
    return [{
      source: "/compliance/:path*",
      headers: [
        { key: "Cache-Control", value: "private, no-store" },
        { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }
      ]
    }, {
      source: "/artifacts/:path*",
      headers: [
        { key: "Cache-Control", value: "private, no-store" },
        { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Content-Type-Options", value: "nosniff" }
      ]
    }];
  },
  async redirects() {
    const registryDocs = [
      "beta-status",
      "api-reference",
      "architecture",
      "ci",
      "cli",
      "deploy",
      "introduction",
      "llm-integration",
      "package-decisions",
      "policy",
      "quickstart",
      "registry-configuration",
      "registry-seeding",
      "troubleshooting"
    ];

    return [
      {
        source: "/docs/alpha-status",
        destination: "/docs/registry/beta-status",
        permanent: true
      },
      {
        source: "/docs/registry/alpha-status",
        destination: "/docs/registry/beta-status",
        permanent: true
      },
      ...registryDocs.map((slug) => ({
        source: `/docs/${slug}`,
        destination: `/docs/registry/${slug}`,
        permanent: false
      })),
      {
        source: "/docs/node-base",
        destination: "/docs/node-base/overview",
        permanent: false
      },
      {
        source: "/docs/node-base-observed-mode",
        destination: "/docs/node-base/observed-mode",
        permanent: false
      },
      {
        source: "/docs/node-base-reports",
        destination: "/docs/node-base/reports",
        permanent: false
      },
      {
        source: "/docs/node-base-safe-mode",
        destination: "/docs/node-base/safe-mode",
        permanent: false
      }
    ];
  }
};

export default nextConfig;
