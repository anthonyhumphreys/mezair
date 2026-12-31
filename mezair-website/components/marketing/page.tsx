import { MezairMark } from "@/components/site/mezair-mark";
import { SiteFooter } from "@/components/site/footer";
import { SiteHeader } from "@/components/site/header";
import { Waitlist } from "@/components/site/waitlist";
import { publicAnalyticsUrl } from "@/lib/analytics-policy";
import { siteUrl } from "@/lib/metadata";
import { releasesUrl } from "@/lib/site";
import { MarkOnView } from "./mark-on-view";

export function MarketingPage({ active, children }: { active: string; children: React.ReactNode }) {
  return (
    <div className="cine">
      <SiteHeader active={active} />
      <main id="main-content">{children}</main>
      <SiteFooter showAnalyticsPreferences={Boolean(publicAnalyticsUrl(siteUrl + active))} />
    </div>
  );
}

function Actions({ secondary }: { secondary?: React.ReactNode }) {
  return (
    <div className="actions">
      <Waitlist />
      {secondary ?? (
        <a className="text-link" href={releasesUrl}>
          Download Desktop free
        </a>
      )}
      <p className="fine">
        One waitlist for hosted Sync &amp; Mesh and Cloud Agents. Only selected testers get Cloud Agents access.
      </p>
    </div>
  );
}

export function Hero({
  title,
  children,
  secondary,
  wall
}: {
  title: React.ReactNode;
  children: React.ReactNode;
  secondary?: React.ReactNode;
  /** The homepage wall of captures. It starts beside the title and runs on past the orange. */
  wall?: React.ReactNode;
}) {
  const hero = (
    <section className={`orange hero${wall ? " home-hero" : ""}`}>
      <MezairMark className="giant" />
      <div className="wrap">
        <h1>{title}</h1>
        <div className="hero-row">
          <p className="lead">{children}</p>
          <Actions secondary={secondary} />
        </div>
      </div>
    </section>
  );
  if (!wall) return hero;
  return (
    <div className="spill">
      {hero}
      {wall}
    </div>
  );
}

export function CloudAgents() {
  return (
    <section className="wrap band split cloud" id="cloud">
      <h2>Fresh horses are on the way.</h2>
      <div>
        <p className="lead">
          We’re building <strong>Mezair Cloud Agents</strong> so you can send work from Desktop to machines we
          run, even when all yours are busy.
        </p>
        <p className="detail">
          A Sync &amp; Mesh invite doesn’t guarantee Cloud Agents access. Pricing and availability are still to be
          confirmed.
        </p>
        <Waitlist />
      </div>
    </section>
  );
}

export function Close() {
  return (
    <section className="orange close">
      <div className="wrap">
        <MarkOnView className="closing-mark" />
        <h2>Take the reins.</h2>
        <Actions />
      </div>
    </section>
  );
}
