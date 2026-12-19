import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { AuthNotConfigured, BackendNotConfigured } from "@/components/account/not-configured";
import { EntitlementStateBadge, entitlementSummary } from "@/components/account/entitlement";
import { DeviceSignInGuidance } from "@/components/account/device-sign-in-guidance";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  formatBytes,
  hostedFailureMessage,
  loadAccountContext,
  tryHosted
} from "@/lib/account";
import { getAccount, getBilling, listDevices } from "@/lib/hosted";
import { complianceDatabaseUrl } from "@/compliance/lib/config";
import type { HostedIdentity } from "@/lib/hosted/types";

export const metadata = { title: "Account overview | Mezair" };

export default async function AccountOverviewPage() {
  const ctx = await loadAccountContext();
  if (ctx.status === "auth-unconfigured") return <AuthNotConfigured />;

  const { user } = ctx;
  return (
    <div className="grid gap-6">
      <header className="grid gap-1">
        <h1 className="text-3xl font-semibold tracking-[-0.02em]">Account</h1>
        <p className="text-sm text-muted-foreground">
          Your sign-in, Compliance projects, Sync &amp; Mesh access and paired devices.
        </p>
        <Link href="/account/billing" className="mt-2 w-fit text-sm font-medium underline underline-offset-4">
          Manage subscriptions
        </Link>
      </header>

      {ctx.status === "backend-unconfigured" ? (
        <BackendNotConfigured />
      ) : (
        <OverviewData identity={ctx.identity} />
      )}
      <Card>
        <CardHeader>
          <CardTitle>Sign-in</CardTitle>
          <CardDescription>WorkOS identity backing this account.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs font-medium text-muted-foreground">Name</dt>
              <dd className="mt-0.5">{user.name ?? user.firstName ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-muted-foreground">Email</dt>
              <dd className="mt-0.5">{user.email}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-muted-foreground">WorkOS user id</dt>
              <dd className="mt-0.5 font-mono text-xs">{user.id}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}

async function OverviewData({ identity }: { identity: HostedIdentity }) {
  const [account, billing, devices] = await Promise.all([
    tryHosted(() => getAccount(identity)),
    tryHosted(() => getBilling(identity)),
    tryHosted(() => listDevices(identity))
  ]);

  const entitlement = billing.ok ? { ok: true as const, data: billing.data.entitlement } : billing;
  const compliance = billing.ok && billing.data.complianceAccess;
  const noAccount = !account.ok && account.code === "not-found";
  const needsSubscription = entitlement.ok &&
    (entitlement.data.reason === "subscription-required" || entitlement.data.reason === "preview-ended");

  return (
    <>
      {devices.ok && (
        <Button asChild className="w-fit">
          {devices.data.devices.some((device) => !device.revoked)
            ? <Link href="/account/workspace">Open workspace <ArrowRight aria-hidden="true" /></Link>
            : <Link href="/account/devices">Connect your first machine <ArrowRight aria-hidden="true" /></Link>}
        </Button>
      )}
      {billing.ok && billing.data.lifecycle === "active" && billing.data.complianceAccess !== undefined && (
        <Card>
          <CardHeader>
            <CardTitle>Mezair Compliance · Beta</CardTitle>
            <CardDescription>
              {compliance === "sync"
                ? "Included with your hosted Sync & Mesh subscription."
                : compliance === "standalone"
                  ? "Your standalone subscription includes Compliance projects, reviews and PDF exports."
                  : "Available on its own or with a hosted Sync & Mesh subscription."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-4 text-sm">
            {compliance && complianceDatabaseUrl() && (
              <Button asChild size="sm">
                <Link href="/compliance">Open Compliance <ArrowRight aria-hidden="true" /></Link>
              </Button>
            )}
            <Link href="/account/billing#compliance" className="underline underline-offset-4">
              {compliance ? "Manage access and workspaces" : "View plans and previous projects"}
            </Link>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-3">
            <div className="grid gap-1.5">
              <CardTitle>Sync &amp; Mesh status</CardTitle>
              <CardDescription>
                Current access state and limits reported by the backend.
              </CardDescription>
            </div>
            {entitlement.ok ? <EntitlementStateBadge state={entitlement.data.state} /> : null}
          </div>
        </CardHeader>
        <CardContent className="grid gap-4">
          {entitlement.ok ? (
            <>
              <p className="text-sm text-muted-foreground">
                {entitlementSummary(entitlement.data)}
              </p>
              {needsSubscription ? (
                <Button asChild size="sm" className="w-fit">
                  <Link href="/account/billing">
                    {compliance === "standalone" ? "Upgrade to Sync & Mesh" : "View Sync & Mesh plans"}
                    <ArrowRight data-icon="inline-end" aria-hidden="true" />
                  </Link>
                </Button>
              ) : null}
              <dl className="grid gap-3 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Device limit</dt>
                  <dd className="mt-0.5 font-mono text-xs">{entitlement.data.limits.devices}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Artifact storage</dt>
                  <dd className="mt-0.5 font-mono text-xs">
                    {entitlement.data.limits.artifactBytes === null
                      ? "Fair use"
                      : formatBytes(entitlement.data.limits.artifactBytes)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">History storage</dt>
                  <dd className="mt-0.5 font-mono text-xs">
                    {entitlement.data.limits.historyBytes === null
                      ? "Fair use"
                      : formatBytes(entitlement.data.limits.historyBytes)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Access funded by</dt>
                  <dd className="mt-0.5 text-sm">
                    {entitlement.data.fundedBy === "team" ? (
                      <Link href="/account/organizations" className="underline underline-offset-4">
                        Organisation subscription
                      </Link>
                    ) : entitlement.data.fundedBy === "personal" ? (
                      "Personal subscription"
                    ) : entitlement.data.fundedBy === "preview" ? (
                      "Beta access"
                    ) : (
                      <Link href="/account/billing" className="underline underline-offset-4">View hosted access</Link>
                    )}
                  </dd>
                </div>
              </dl>
              {entitlement.data.planKey ? (
                <p className="text-sm text-muted-foreground">
                  Plan: <span className="font-mono text-xs">{entitlement.data.planKey}</span>
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {entitlement.code === "not-found"
                ? "Hosted Sync & Mesh setup is incomplete. Check your signup and subscription status in Billing."
                : hostedFailureMessage(entitlement.code, entitlement.status)}
            </p>
          )}
          {noAccount && entitlement.ok ? (
            <p className="text-sm text-muted-foreground">
              Finish your hosted signup in Billing before connecting a device.
            </p>
          ) : !account.ok ? (
            <p className="text-sm text-muted-foreground">
              {hostedFailureMessage(account.code, account.status)}
            </p>
          ) : account.data.lifecycle !== "active" ? (
            <p role="alert" className="text-sm text-destructive">
              This hosted account is {account.data.lifecycle} — see the Data section.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Devices</CardTitle>
          <CardDescription>Machines connected to this account.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {devices.ok ? (
            <p className="text-sm text-muted-foreground">
              {devices.data.devices.filter((device) => !device.revoked).length} active
              {devices.data.devices.some((device) => device.revoked)
                ? `, ${devices.data.devices.filter((device) => device.revoked).length} revoked`
                : ""}
              .
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {devices.code === "not-found"
                ? "No devices are connected yet."
                : hostedFailureMessage(devices.code, devices.status)}
            </p>
          )}
          <div>
            <Button asChild size="sm" variant="outline">
              <Link href="/account/devices">
                Manage devices
                <ArrowRight data-icon="inline-end" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>

      {entitlement.ok && entitlement.data.capabilities.syncWrite ? <DeviceSignInGuidance /> : null}
    </>
  );
}
