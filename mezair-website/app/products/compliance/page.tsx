import Link from "next/link";
import { Hero, MarketingPage } from "@/components/marketing/page";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Mezair Compliance | Project evidence and reviews",
  description:
    "Connect decisions and reviews to a DPIA or security assurance pack. Track missing answers and export the revision you reviewed.",
  path: "/products/compliance"
});

export default function CompliancePage() {
  return (
    <MarketingPage active="/products/compliance">
      <Hero
        title={
          <>
            What backs up
            <br />
            each answer?
          </>
        }
        secondary={
          <Link className="text-link" prefetch={false} href="/account/billing#compliance">
            Check Compliance access
          </Link>
        }
      >
        Mezair Compliance turns project decisions into a DPIA or security assurance pack. See who reviewed each
        answer and what still needs evidence.
      </Hero>
      <section className="wrap split band">
        <div>
          <h2>Show your working.</h2>
          <p className="lead">
            Start with a question from your pack. Attach the decision that answers it, straight from Desktop.
          </p>
          <p className="detail">
            Select a review, work item or architecture decision. Edit the statement and source before you submit
            them. The linked repository stays on your machine.
          </p>
          <Link className="text-link" href="/docs/compliance/get-started">
            Connect Desktop
          </Link>
        </div>
        <figure className="evidence">
          <figcaption>Example DPIA · Customer support portal · Revision 4</figcaption>
          <h3>How long do you keep ticket attachments?</h3>
          <dl>
            <dt>Decision</dt>
            <dd>Delete attachments 30 days after the case closes.</dd>
            <dt>Linked evidence</dt>
            <dd>ADR 14 · Ticket retention</dd>
            <dt>Still open</dt>
            <dd>When are backups removed?</dd>
          </dl>
        </figure>
      </section>
      <section className="wrap cost">
        <h2>Before you export.</h2>
        <dl className="rates">
          <div>
            <dt>Review each revision</dt>
            <dd>
              Accept or dismiss findings and record section reviews. A new revision flags earlier reviews as
              changed. Export the current revision as a PDF.
            </dd>
            <dd>Project assessments don’t certify compliance.</dd>
          </div>
          <div>
            <dt>Control who sees it</dt>
            <dd>
              Keep a project personal or share it with assigned team members. Submitted content lives on the
              hosted service, separate from encrypted Sync data.
            </dd>
            <dd>
              <Link href="/docs/compliance/data-and-access" className="text-link">
                Data and access
              </Link>
            </dd>
          </div>
          <div>
            <dt>Compliance beta</dt>
            <dd>
              Available separately or included with paid hosted Sync &amp; Mesh. If paid access ends, you can
              still read and export existing projects while you have workspace access.
            </dd>
            <dd>
              <Link href="/pricing#plan-compliance" className="text-link">
                See pricing
              </Link>
            </dd>
          </div>
        </dl>
      </section>
    </MarketingPage>
  );
}
