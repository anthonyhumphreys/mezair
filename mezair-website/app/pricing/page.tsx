import Link from "next/link";
import { Plus } from "lucide-react";
import { Hero, MarketingPage } from "@/components/marketing/page";
import { Waitlist } from "@/components/site/waitlist";
import { pageMetadata } from "@/lib/metadata";
import { plans, pricingFaqs, releasesUrl } from "@/lib/site";

export const metadata = pageMetadata({
  title: "Pricing | Mezair",
  description:
    "Desktop is free. Compare free self-hosting, hosted Sync & Mesh, Team, Compliance and Cloud Agents. Paid pricing is TBC.",
  path: "/pricing"
});

/** A stable analytics label for a question. */
const slugify = (text: string) =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-|-$/g, "");

export default function PricingPage() {
  return (
    <MarketingPage active="/pricing">
      <Hero
        title="Pricing."
        secondary={
          <Link className="text-link" prefetch={false} href="/account/billing">
            Check your account
          </Link>
        }
      >
        Desktop is free. Run Sync &amp; Mesh yourself or join the hosted beta waitlist. Paid hosted signup hasn’t
        opened yet.
      </Hero>
      <section className="wrap band" aria-label="Plans">
        {plans.map((plan) => (
          <article key={plan.id} className="plan" id={`plan-${plan.id}`}>
            <div>
              <h2>{plan.name}</h2>
              <p>{plan.summary}</p>
            </div>
            <div>
              <details>
                <summary data-analytics-event="plan_expanded" data-analytics-item={plan.id}>
                  What’s included<span className="sr-only"> in {plan.name}</span> <Plus size={18} aria-hidden="true" />
                </summary>
                <ul>
                  {plan.features.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </details>
              {plan.note && <p>{plan.note}</p>}
            </div>
            <div>
              <p>
                <strong>{plan.price}</strong> {plan.cadence}
              </p>
              <a className="text-link" href={plan.cta.href}>
                {plan.cta.label}
              </a>
              {plan.id === "desktop" && (
                <a className="text-link" href={releasesUrl}>
                  Windows and Linux
                </a>
              )}
            </div>
          </article>
        ))}
        <article className="plan" id="hosted-compute">
          <div>
            <h2>Cloud Agents</h2>
            <p>We’re building a way to run agents on machines we host.</p>
          </div>
          <p>Only selected beta testers get access. A Sync &amp; Mesh invitation doesn’t guarantee a place.</p>
          <div>
            <p><strong>TBC</strong></p>
            <Waitlist />
          </div>
        </article>
        <p className="detail">You pay your own model and sandbox providers directly. Mezair adds no markup.</p>
      </section>
      <section className="orange band" id="questions">
        <div className="wrap split">
          <h2>Common questions.</h2>
          <div className="faq">
            {pricingFaqs.map(({ q, a }) => (
              <details key={q}>
                <summary data-analytics-event="faq_opened" data-analytics-item={slugify(q)}>
                  {q}
                  <Plus size={20} aria-hidden="true" />
                </summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </MarketingPage>
  );
}
