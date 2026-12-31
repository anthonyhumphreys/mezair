import Link from "next/link";
import { Menu } from "lucide-react";
import { MezairMark } from "@/components/site/mezair-mark";
import { NavMenu } from "@/components/site/nav-menu";
import { ThemeToggle } from "@/components/site/theme-toggle";
import { Waitlist } from "@/components/site/waitlist";
import { githubRepositoryUrl, releasesUrl } from "@/lib/site";
import { workosConfigured } from "@/lib/workos-env";

/**
 * The orange masthead on every page. Marketing pages offer the waitlist; docs,
 * account and shared items (`reading`) offer the download and the light/dark toggle.
 */
export function SiteHeader({ active, reading = false }: { active?: string; reading?: boolean }) {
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
    <div className="chrome">
      <header className="orange">
        <div className="wrap masthead">
          <Link href="/" className="mk-hover brand" aria-label="Mezair home">
            <MezairMark /> Mezair
          </Link>
          <nav className="desktop-links" aria-label="Main navigation">
            {links}
          </nav>
          <div className="masthead-actions">
            {reading && <ThemeToggle className="theme-toggle" />}
            {reading ? (
              <a className="waitlist" href={releasesUrl}>
                <span>
                  Download<span className="wide-only"> Desktop</span>
                </span>
              </a>
            ) : (
              <Waitlist />
            )}
          </div>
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
    </div>
  );
}
