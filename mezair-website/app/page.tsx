import Link from "next/link";
import { getImageProps } from "next/image";
import { screen, type ScreenId } from "@/lib/screens";
import { Features } from "@/components/marketing/features";
import { Close, CloudAgents, Hero, MarketingPage } from "@/components/marketing/page";
import { Shot } from "@/components/marketing/shot";
import { githubRepositoryUrl, individualMonthlyPrice } from "@/lib/site";

const tools = [
  ["Terminal", "terminal-and-editor"],
  ["Code editor", "terminal-and-editor"],
  ["Browser preview", "build-inspect-and-run"],
  ["Git and pull requests", "git-workflows"],
  ["Linear, Jira, Azure DevOps", "work-items-and-planning"],
  ["Scheduled automations", "automations"],
  ["Database insights", "database-guide"],
  ["Diagrams", "knowledge-tools"],
  ["Architecture decisions", "knowledge-tools"],
  ["Confluence docs", "knowledge-tools"],
  ["Skills and MCP servers", "agent-tools"],
  ["Compliance evidence", "/products/compliance"],
  ["iPhone and widgets", "companion-surfaces"],
  ["Apple Watch", "companion-surfaces"],
  ["CarPlay pilot and Siri", "companion-surfaces"],
  ["Raycast and menu bar", "companion-surfaces"]
];

function heroImage(id: ScreenId, sizes: string) {
  const { file, width, height } = screen(id);
  return getImageProps({
    src: file,
    width,
    height,
    sizes,
    loading: "eager",
    fetchPriority: "high",
    alt: "A Mezair Desktop thread raising the retry limit from three to five, with 14 passing tests and two changed files ready to review."
  }).props;
}

export default function Home() {
  const desktop = heroImage("desktop-run-complete", "(min-width: 1352px) 1312px, 96vw");
  const mobile = heroImage("retry-workflow-mobile", "95vw");
  return (
    <MarketingPage active="/">
      <Hero
        home
        title={
          <>
            One app.
            <br />
            All the
            <br />
            horsepower.
          </>
        }
      >
        Run Codex, Claude Code, Grok Build, Devin and more from one free desktop app, on every computer you own.
      </Hero>
      <div className="wrap lift">
        <picture>
          <source
            media="(max-width: 560px)"
            srcSet={mobile.srcSet}
            sizes={mobile.sizes}
            width={mobile.width}
            height={mobile.height}
          />
          <img {...desktop} alt={desktop.alt} />
        </picture>
        <p className="providers">
          Bring your existing subscriptions or connect{" "}
          <Link href="/docs/desktop/chat-personas-and-llm">OpenAI, Azure AI Foundry or LLMGateway</Link>. Amazon
          Bedrock support is on the way.
        </p>
      </div>

      <section className="wrap band split" id="machines">
        <div>
          <h2>Harness the other machines.</h2>
          <p className="lead">
            Your laptop shouldn’t do all the pulling. With Sync &amp; Mesh, send jobs to the Mac in the office or
            the Linux box under the desk.
          </p>
          <ul className="points">
            <li>Watch the output live. Approve the next step from your iPhone.</li>
            <li>Move a session to another computer and carry on.</li>
            <li>Sync your workspace settings with end-to-end encryption.</li>
          </ul>
          <Link className="text-link" href="/sync">
            Explore Sync &amp; Mesh
          </Link>
        </div>
        <Shot id="mesh-jobs" caption={false} className="machine" />
      </section>

      <section className="orange band" id="everything">
        <div className="wrap">
          <h2>
            That’s one trick.
            <br />
            Here are the rest.
          </h2>
          <Features />
          <ul className="tools">
            {tools.map(([name, path]) => (
              <li key={name}>
                <Link href={path.startsWith("/") ? path : `/docs/desktop/${path}`}>{name}</Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <CloudAgents />
      <section className="wrap cost" id="price">
        <h2>Free to ride.</h2>
        <dl className="rates">
          <div>
            <dt>Desktop</dt>
            <dd>Open source under MIT. Bring your own agent accounts.</dd>
            <dd>Free</dd>
          </div>
          <div>
            <dt>Sync &amp; Mesh, self-hosted</dt>
            <dd>Run our backend on Cloudflare. You pay for infrastructure.</dd>
            <dd>No Mezair fee</dd>
          </div>
          <div>
            <dt>Sync &amp; Mesh, hosted</dt>
            <dd>Invite-only beta. Paid signup hasn’t opened yet.</dd>
            <dd>Planned from {individualMonthlyPrice} a month</dd>
          </div>
          <div>
            <dt>Cloud Agents</dt>
            <dd>In development. Limited beta access.</dd>
            <dd>To be confirmed</dd>
          </div>
        </dl>
        <div className="link-row">
          <Link className="text-link" href="/pricing">
            Compare all plans
          </Link>
          <a className="text-link" href={githubRepositoryUrl}>
            Read the source on GitHub
          </a>
        </div>
      </section>
      <Close />
    </MarketingPage>
  );
}
