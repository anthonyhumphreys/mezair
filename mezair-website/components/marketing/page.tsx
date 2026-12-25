import Link from "next/link";
import { Bricolage_Grotesque } from "next/font/google";
import { Menu } from "lucide-react";
import { MezairMark } from "@/components/site/mezair-mark";
import { NavMenu } from "@/components/site/nav-menu";
import { SiteFooter } from "@/components/site/footer";
import { publicAnalyticsUrl } from "@/lib/analytics-policy";
import { siteUrl } from "@/lib/metadata";
import { workosConfigured } from "@/lib/workos-env";
import { githubRepositoryUrl, releasesUrl } from "@/lib/site";
import { MarkOnView } from "./mark-on-view";

const display = Bricolage_Grotesque({ subsets: ["latin"], axes: ["opsz"], display: "swap" });

export function Waitlist() {
  // This route starts an AuthKit redirect. Only request it on explicit navigation.
  return (
    <a className="waitlist" href="/waitlist">
      Join the waitlist
    </a>
  );
}

function Header({ active }: { active: string }) {
  const links = [
    ["/sync", "Sync & Mesh"],
    ["/#cloud", "Cloud Agents"],
    ["/#everything", "Features"],
    ["/pricing", "Pricing"],
    ["/docs", "Docs"],
    ...(workosConfigured() ? [["/account", "Account"]] : [])
  ].map(([href, label]) => (
    <Link key={href} href={href} prefetch={href === "/account" ? false : null} aria-current={active === href ? "page" : undefined}>
      {label}
    </Link>
  ));
  return (
    <header className="orange">
      <div className="wrap masthead">
        <Link href="/" className="mk-hover brand" aria-label="Mezair home">
          <MezairMark /> Mezair
        </Link>
        <nav className="desktop-links" aria-label="Main navigation">
          {links}
        </nav>
        <Waitlist />
        <nav className="mobile-links" aria-label="Main navigation">
          <NavMenu
            label="Menu"
            labelClassName="menu-trigger"
            panelClassName="menu-panel"
            buttonContent={<Menu />}
          >
            {links}
            <Link href="/products/compliance">Compliance</Link>
            <a href={releasesUrl}>Download Desktop</a>
            <a href={githubRepositoryUrl}>GitHub</a>
          </NavMenu>
        </nav>
      </div>
    </header>
  );
}

export function MarketingPage({ active, children }: { active: string; children: React.ReactNode }) {
  return (
    <div className={`cine ${display.className}`}>
      <Header active={active} />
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
