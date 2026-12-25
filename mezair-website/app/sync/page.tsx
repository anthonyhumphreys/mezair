import Link from "next/link";
import { CloudAgents, Hero, MarketingPage } from "@/components/marketing/page";
import { MeshStage } from "@/components/marketing/mesh-stage";
import { Shot } from "@/components/marketing/shot";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Sync & Mesh | Mezair",
  description:
    "Sync your Desktop setup, run jobs on another computer and hand off a session at the same commit. Self-host or join the hosted beta waitlist.",
  path: "/sync"
});

export default function SyncPage() {
  return (
    <MarketingPage active="/sync">
      <Hero
        title={
          <>
            Sync &amp; Mesh.
            <br />
            Put every machine
            <br />
            to work.
          </>
        }
        secondary={
          <Link className="text-link" href="/docs/sync/self-deploy">
            Self-host for free
          </Link>
        }
      >
        Sync keeps your Desktop settings up to date across devices. Mesh lets you start a job on your laptop and
        run it on the machine with power to spare.
      </Hero>

      <section className="wrap band" aria-label="Sync and Mesh walkthrough">
        <MeshStage />
      </section>

      <section className="wrap split cost" id="mesh-title">
        <div>
          <h2>Leave the laptop at home.</h2>
          <p className="lead">
            Pick a worker and a commit. The worker checks out its own worktree and runs the job with its own
            logins.
          </p>
          <p className="detail">
            Pick up the thread on your iPhone to check progress or send a follow-up. With session handoff,
            you can move the session to another computer at the same commit once you’ve pushed your changes.
          </p>
          <p className="detail">
            <strong>Multiplayer.</strong> Choose what to share and send a teammate an encrypted thread snapshot.
            They can import it into their own workspace and continue privately with their own permissions.
          </p>
          <div className="link-row">
            <Link className="text-link" href="/docs/sync/mesh-jobs">
              Run a Mesh job
            </Link>
            <Link className="text-link" href="/docs/sync/session-handoff">
              Move a session
            </Link>
            <Link className="text-link" href="/docs/sync/artifacts-and-shares">
              Share a thread
            </Link>
            <Link className="text-link" href="/docs/desktop/companion-surfaces">
              Pair your phone
            </Link>
          </div>
        </div>
        <Shot id="companion-chat" className="companion" caption={false} sizes="(max-width: 480px) 85vw, 360px" />
      </section>

      <section className="orange band" id="what-syncs">
        <div className="wrap split">
          <h2>What travels with you?</h2>
          <div>
            <p className="lead">
              Workspace definitions, workflow templates, custom agents and the settings you choose. Sync encrypts
              them on your device.
            </p>
            <p className="detail">
              Workspace Sync leaves out repository files, local paths, chat history and credentials. Live Mesh
              sessions are end-to-end encrypted too.
            </p>
            <p className="detail">
              Check the code on a new device, decide which machines can run jobs and revoke access if one goes
              missing.
            </p>
            <div className="link-row">
              <Link className="text-link" href="/docs/sync/devices">
                Device controls
              </Link>
              <Link className="text-link" href="/docs/sync/encryption">
                Encryption and keys
              </Link>
              <Link className="text-link" href="/docs/sync/data-portability">
                Export or delete data
              </Link>
            </div>
          </div>
        </div>
      </section>

      <CloudAgents />
      <section className="wrap cost" id="backends-title">
        <h2>Who runs what?</h2>
        <dl className="rates">
          <div>
            <dt>Hosted Sync &amp; Mesh</dt>
            <dd>
              We run the backend. You supply the workers. The beta is invite-only and paid signup hasn’t opened
              yet.
            </dd>
            <dd>
              <Link className="text-link" href="/pricing">
                See planned prices
              </Link>
            </dd>
          </div>
          <div>
            <dt>Self-hosted Sync &amp; Mesh</dt>
            <dd>Deploy our backend to Cloudflare or use a compatible server. You pay your host directly.</dd>
            <dd>
              <Link className="text-link" href="/docs/sync/self-deploy">
                Set up your backend
              </Link>
            </dd>
          </div>
          <div>
            <dt>Your cloud account</dt>
            <dd>
              Run workflows in temporary AWS, Cloudflare or Vercel sandboxes today. Your provider bills you
              directly.
            </dd>
            <dd>
              <Link className="text-link" href="/docs/cloud/agent-sandboxes">
                Connect a sandbox
              </Link>
            </dd>
          </div>
        </dl>
        <div className="link-row">
          <Link className="text-link" href="/docs/sync/status-and-limits">
            Beta limits
          </Link>
          <Link className="text-link" href="/docs/sync/lan-first-routes">
            LAN-first routing
          </Link>
          <Link className="text-link" href="/docs/sync">
            Sync &amp; Mesh docs
          </Link>
        </div>
      </section>
    </MarketingPage>
  );
}
