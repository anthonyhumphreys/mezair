import Link from "next/link";
import { MarketingPage } from "@/components/marketing/page";
import { AnalyticsPreferencesButton } from "@/components/site/private-analytics";
import { MezairMark } from "@/components/site/mezair-mark";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Website privacy | Mezair",
  description: "What mezair.dev measures if you allow analytics, what it never collects, and how to change your mind.",
  path: "/privacy"
});

const collected = [
  ["Pages", "The public pages you open, how long you stay and how far you scroll. We remove everything after the ? or # in the address."],
  ["Clicks", "Downloads, waitlist buttons, links to other sites, and which features, plans and questions you open. Also whether you finished signing in from the waitlist, but not who you are."],
  ["Docs", "Searches, the result you chose, missing pages and copied code blocks. We withhold searches that look like email addresses, keys or long numbers, but please don’t type personal details into search."],
  ["Your visit", "The site that linked to you, campaign labels in the link, browser and operating system names, device type, window size, language, time zone and page speed."]
];

export default function PrivacyPage() {
  return (
    <MarketingPage active="/privacy">
      <section className="orange hero">
        <MezairMark className="giant" />
        <div className="wrap">
          <h1>
            Your visit,
            <br />
            your call.
          </h1>
          <div className="hero-row">
            <p className="lead">
              This page covers analytics on mezair.dev. Nothing is measured until you allow it, and the site works the
              same if you don’t.
            </p>
            <AnalyticsPreferencesButton className="waitlist" />
          </div>
        </div>
      </section>

      <section className="wrap band" aria-labelledby="collected">
        <h2 id="collected">If you allow it.</h2>
        <dl className="rates notice">
          {collected.map(([name, detail]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{detail}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="orange band">
        <div className="wrap split">
          <h2>What we leave out.</h2>
          <div>
            <p className="lead">No account names or emails, screen recordings, keystrokes, advertising IDs or cookies.</p>
            <p className="detail">
              Account, sign-in, workspace, Compliance and shared-item pages aren’t tracked. We don’t build a profile of
              you or connect your visit to a Mezair account, and we tell PostHog not to record your IP address or look
              up your location.
            </p>
          </div>
        </div>
      </section>

      <section className="wrap band" aria-labelledby="how">
        <h2 id="how">How it works.</h2>
        <dl className="rates notice">
          <div>
            <dt>Who</dt>
            <dd>
              Anthony Humphreys runs this site and decides how the data is used. PostHog processes it for us in the EU.
            </dd>
          </div>
          <div>
            <dt>Why</dt>
            <dd>To learn which pages and docs help, fix the ones that don’t, and see where visitors find us. The legal basis is your consent.</dd>
          </div>
          <div>
            <dt>In your browser</dt>
            <dd>
              We save your choice for six months, then ask again. If you allow analytics, PostHog also stores a random ID
              and session details so we can tell a return visit from a new one.
            </dd>
          </div>
          <div>
            <dt>How long we keep it</dt>
            <dd>
              12 months. PostHog then deletes it in batches, so some data can stay a little longer.
            </dd>
          </div>
          <div>
            <dt>Changing your mind</dt>
            <dd>
              Use Analytics preferences in the footer. Declining stops collection straight away and deletes the random
              ID from this browser. Do Not Track and Global Privacy Control keep analytics off.
            </dd>
          </div>
          <div>
            <dt>Your rights</dt>
            <dd>
              You can ask for a copy of your data, or for us to delete it, and you can complain to your data protection
              authority. Without the random ID we usually can’t tell which visits were yours. Email{" "}
              <a className="text-link" href="mailto:anth@mezair.dev">anth@mezair.dev</a>.
            </dd>
          </div>
          <div>
            <dt>Mezair Desktop</dt>
            <dd>
              The app has its own, separate setting.{" "}
              <Link className="text-link" href="/docs/desktop/settings-and-diagnostics">Desktop privacy settings</Link>
            </dd>
          </div>
        </dl>
      </section>
    </MarketingPage>
  );
}
