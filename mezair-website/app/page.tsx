import Link from "next/link";
import { Features } from "@/components/marketing/features";
import { Close, CloudAgents, Hero, MarketingPage } from "@/components/marketing/page";
import { Ride } from "@/components/marketing/ride";
import { Shot } from "@/components/marketing/shot";
import { Wall } from "@/components/marketing/wall";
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

export default function Home() {
  return (
    <MarketingPage active="/">
      <Hero
        wall={
          <div className="overrun">
            <Wall />
            <p className="wrap providers">
              Bring your existing subscriptions or connect{" "}
              <Link href="/docs/desktop/chat-personas-and-llm">OpenAI, Azure AI Foundry or LLMGateway</Link>. Amazon
              Bedrock support is on the way.
            </p>
          </div>
        }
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
        Run Codex, Claude Code, Grok Build and Devin in one free desktop app. Connect your computers and iPhone with Sync &amp; Mesh.
      </Hero>

      <Ride />

      <section className="wrap split band" id="handoff" aria-labelledby="handoff-title">
        <div>
          <h2 id="handoff-title">Pass the baton.</h2>
          <p className="lead">Sync &amp; Mesh</p>
          <ul className="points">
            <li>
              <strong>Session handoff.</strong> Commit and push your changes, then move the session to
              another trusted computer. It resumes at the same commit from an encrypted checkpoint.
            </li>
            <li>
              <strong>Multiplayer.</strong> Share a snapshot of the thread with a teammate. They can
              review the context and continue in a private chat with their own agent.
            </li>
          </ul>
          <div className="link-row">
            <Link className="text-link" href="/sync">Explore Sync &amp; Mesh</Link>
            <Link className="text-link" href="/waitlist">Join the hosted beta waitlist</Link>
          </div>
        </div>
        <Shot id="mesh-session" caption={false} />
      </section>

      <section className="orange band" id="everything">
        <div className="wrap">
          <h2>
            More under the hood.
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
