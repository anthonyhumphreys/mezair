import Link from "next/link";
import { Features } from "@/components/marketing/features";
import { Close, CloudAgents, Hero, MarketingPage } from "@/components/marketing/page";
import { Ride } from "@/components/marketing/ride";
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
        Run Codex, Claude Code, Grok Build, Devin and more from one free desktop app, on every computer you own.
      </Hero>

      <Ride />

      <section className="orange band" id="everything">
        <div className="wrap">
          <h2>
            That’s four tricks.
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
