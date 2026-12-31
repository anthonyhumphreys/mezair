import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { Archivo, Bricolage_Grotesque, JetBrains_Mono } from "next/font/google";
import { PrivateAnalytics } from "@/components/site/private-analytics";
import { ThemeScript } from "@/components/site/theme-script";
import { siteName, siteUrl } from "@/lib/metadata";
import { githubRepositoryUrl, latestDesktopDmgUrl } from "@/lib/site";
import "./globals.css";
import "./marketing.css";
import "./mark.css";

// Archivo carries reading text. Bricolage Grotesque carries headings and the marketing pages.
const archivo = Archivo({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-sans",
  display: "swap"
});

const display = Bricolage_Grotesque({
  subsets: ["latin"],
  axes: ["opsz"],
  variable: "--font-display",
  display: "swap"
});

const mono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap"
});

const title = "Mezair | One app. All the horsepower.";
const description =
  "Run Codex, Claude Code, Grok Build, Devin and more in one free desktop app. Connect Azure AI Foundry and put your other machines to work with Sync & Mesh.";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title,
  description,
  applicationName: siteName,
  authors: [{ name: "Anthony Humphreys", url: githubRepositoryUrl }],
  creator: "Anthony Humphreys",
  keywords: [
    "coding agents",
    "AI coding",
    "Codex",
    "Claude Code",
    "Grok Build",
    "Devin",
    "Azure AI Foundry",
    "Sync & Mesh",
    "Cloud Agents",
    "desktop app",
    "open source",
    "code review",
    "software factories",
    "encrypted sync",
    "remote execution",
    "developer tools"
  ],
  category: "developer tools",
  alternates: { canonical: "/" },
  icons: {
    icon: [{ url: "/mezair-mark.svg", type: "image/svg+xml" }],
    shortcut: ["/mezair-mark.svg"],
    apple: [{ url: "/mezair-icon.png", sizes: "512x512", type: "image/png" }]
  },
  openGraph: {
    title,
    description,
    type: "website",
    url: "/",
    siteName,
    locale: "en_GB"
  },
  twitter: {
    card: "summary_large_image",
    title,
    description
  },
  formatDetection: { telephone: false, email: false, address: false }
};

export const viewport: Viewport = {
  // The orange masthead sits at the top of every page.
  themeColor: "#ff8a2a",
  colorScheme: "dark light"
};

const structuredData = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "SoftwareApplication",
      "@id": `${siteUrl}/#desktop`,
      name: "Mezair Desktop",
      applicationCategory: "DeveloperApplication",
      operatingSystem: "macOS, Windows, Linux",
      description,
      url: siteUrl,
      downloadUrl: latestDesktopDmgUrl,
      license: "https://opensource.org/licenses/MIT",
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "GBP" },
      image: `${siteUrl}/opengraph-image`,
      codeRepository: githubRepositoryUrl
    },
    {
      "@type": "WebSite",
      "@id": `${siteUrl}/#website`,
      name: siteName,
      url: siteUrl
    }
  ]
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${archivo.variable} ${display.variable} ${mono.variable}`} data-scroll-behavior="smooth" suppressHydrationWarning>
      <head>
        <ThemeScript />
        <script
          type="application/ld+json"
          // Static, site-owned JSON; no user input reaches it.
          dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }}
        />
      </head>
      <body>
        <a href="#main-content" className="skip-link">Skip to content</a>
        {children}
        <Suspense fallback={null}><PrivateAnalytics /></Suspense>
      </body>
    </html>
  );
}
