import Link from "next/link";
import { ArrowRight, CheckCircle2, CircleDashed, FileCheck2 } from "lucide-react";
import { SiteFooter } from "@/components/site/footer";
import { SiteHeader } from "@/components/site/header";
import { Button } from "@/components/ui/button";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Mezair Compliance | Project evidence and reviews",
  description:
    "Connect decisions and reviews to a DPIA or security assurance pack. Track missing answers and export the revision you reviewed.",
  path: "/products/compliance",
});

const steps = [
  [
    "Choose a framework",
    "Start with a DPIA or security assurance pack. Each project keeps the framework version you selected until you choose to upgrade it.",
  ],
  [
    "Attach evidence",
    "Select an ADR, review or work item in Desktop. Edit the source and statement before you send them. A linked repository stays on your machine.",
  ],
  [
    "Review the revision",
    "Accept or dismiss findings, link evidence and record section reviews. A new revision marks earlier reviews as changed. Export the current revision as a PDF.",
  ],
];

export default function CompliancePage() {
  return (
    <div className="cine min-h-screen">
      <SiteHeader showThemeToggle={false} />
      <main id="main-content">
        <section className="cine-hero cine-lit" aria-labelledby="compliance-title">
          <div className="cine-wide grid items-center gap-12 lg:grid-cols-[1.1fr_1fr]">
            <div>
              <p className="mb-5 flex items-center gap-2 text-sm font-semibold text-accent">
                <FileCheck2 size={18} />
                Mezair Compliance · Beta
              </p>
              <h1 id="compliance-title" className="cine-title">
                What backs up each answer?
              </h1>
              <p className="cine-lede mt-6 max-w-[48ch]">
                Turn project decisions into a DPIA or security assurance pack. See which answers need
                evidence, who reviewed them and what changed.
              </p>
              <div className="mt-7 flex flex-wrap gap-3">
                <Button asChild>
                  <Link href="/account/billing#compliance">
                    Check access <ArrowRight size={16} />
                  </Link>
                </Button>
                <Button asChild variant="outline">
                  <Link href="/docs/compliance/get-started">Connect Desktop</Link>
                </Button>
              </div>
              <p className="cine-fine mt-5">
                £5.99 a month or £59.90 a year. Included with paid hosted Sync &amp; Mesh. Checkout
                availability depends on your account.
              </p>
            </div>
            <figure className="rounded-xl border border-border bg-card p-6 md:p-8">
              <figcaption className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                <span>Example DPIA</span>
                <span>Revision 4</span>
              </figcaption>
              <h2 className="mt-6 text-2xl font-semibold tracking-tight">Customer support portal</h2>
              <dl className="mt-5 divide-y divide-border text-sm">
                <div className="py-4">
                  <dt className="text-muted-foreground">Decision</dt>
                  <dd className="mt-2 leading-6">Remove ticket attachments 30 days after the case closes.</dd>
                </div>
                <div className="py-4">
                  <dt className="text-muted-foreground">Linked evidence</dt>
                  <dd className="mt-2 flex items-center gap-2">
                    <CheckCircle2 className="shrink-0 text-accent" size={16} />
                    ADR 14 · Ticket retention
                  </dd>
                </div>
                <div className="pt-4">
                  <dt className="text-muted-foreground">Still open</dt>
                  <dd className="mt-2 flex items-start gap-2">
                    <CircleDashed size={16} className="mt-0.5 shrink-0" />
                    When are backups removed?
                  </dd>
                </div>
              </dl>
            </figure>
          </div>
        </section>
        <section className="cine-section" aria-labelledby="work-title">
          <div className="page-shell grid gap-10 lg:grid-cols-[4fr_7fr]">
            <h2 id="work-title" className="cine-h2">
              From decision to PDF
            </h2>
            <ol className="divide-y divide-border">
              {steps.map(([title, detail], i) => (
                <li key={title} className="flex items-baseline gap-5 py-5 first:pt-0">
                  <span className="font-mono text-sm text-muted-foreground">0{i + 1}</span>
                  <div>
                    <h3 className="text-xl font-semibold">{title}</h3>
                    <p className="mt-2 leading-7 text-muted-foreground">{detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>
        <section className="cine-section">
          <div className="page-shell grid gap-6 lg:grid-cols-[4fr_7fr]">
            <h2 className="cine-h2">What you share</h2>
            <div className="grid gap-4 leading-7 text-muted-foreground">
              <p>
                Compliance stores submitted content on the hosted service, separately from encrypted Sync
                data. Choose a personal project or share a team project with assigned members. Project
                assessments do not certify compliance.
              </p>
              <p>
                After paid access ends you can read existing projects and export PDFs while you still have
                access to the workspace.
              </p>
              <Link className="cine-link" href="/docs/compliance/data-and-access">
                Read about access and data retention
              </Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
