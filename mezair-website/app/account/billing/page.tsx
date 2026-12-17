import { complianceDatabaseUrl } from "@/compliance/lib/config";
import { archiveWorkspaces } from "@/compliance/lib/organisation";
import { selectComplianceWorkspace } from "../compliance-actions";
import type { Metadata } from "next";
import Link from "next/link";

import { AuthNotConfigured, BackendNotConfigured } from "@/components/account/not-configured";
import { BillingActions } from "@/components/account/billing-actions";
import { EntitlementStateBadge, entitlementSummary } from "@/components/account/entitlement";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDate, hostedFailureMessage, loadAccountContext, tryHosted } from "@/lib/account";
import { getBilling } from "@/lib/hosted";
import type { HostedIdentity } from "@/lib/hosted/types";

export const metadata: Metadata = { title: "Billing | Mezair" };

export default async function BillingPage() {
  const ctx = await loadAccountContext();
  if (ctx.status === "auth-unconfigured") return <AuthNotConfigured />;
  if (ctx.status === "backend-unconfigured") return <BackendNotConfigured />;
  return <BillingData identity={ctx.identity} />;
}

async function BillingData({ identity }: { identity: HostedIdentity }) {
  const billing = await tryHosted(() => getBilling(identity));
  const needsSubscription =
    billing.ok &&
    billing.data.lifecycle === "active" &&
    (billing.data.entitlement.reason === "subscription-required" ||
      billing.data.entitlement.reason === "preview-ended");
  const canCheckout = billing.ok && billing.data.lifecycle === "active" && billing.data.checkoutAvailable;

  const archives =
    billing.ok && complianceDatabaseUrl() && billing.data.lifecycle === "active"
      ? await archiveWorkspaces(identity, billing.data).catch(() => [])
      : [];
  const standalone = billing.ok ? billing.data.complianceSubscription : null;
  const subscribed = standalone && !["canceled", "incomplete_expired"].includes(standalone.status);
  return (
    <div className="grid gap-6">
      <header className="grid gap-2">
        <h1 className="text-3xl font-semibold tracking-[-0.02em]">Billing</h1>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
          {needsSubscription && !standalone ? (
            "Choose standalone Compliance or hosted Sync & Mesh. Only Sync & Mesh requires device setup."
          ) : (
            <>
              Manage your hosted access and subscription. View{" "}
              <Link href="/pricing" className="underline underline-offset-4">
                pricing
              </Link>
              .
            </>
          )}
        </p>
      </header>

      {billing.ok && (
        <Card id="compliance">
          <CardHeader>
            <CardTitle>
              <Link href="/docs/compliance">Mezair Compliance · Beta</Link>
            </CardTitle>
            <CardDescription>
              Keep project evidence, review audit findings and export versioned packs. Included with paid
              hosted Sync &amp; Mesh or £5.99 a month or £59.90 a year on its own.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            {archives.length > 0 && (
              <form className="flex flex-wrap gap-3" action={selectComplianceWorkspace}>
                {archives.map((item) => (
                  <button
                    key={item.key}
                    className="underline"
                    name="workspace"
                    type="submit"
                    value={item.key}
                  >
                    View {item.name} projects and export PDFs
                  </button>
                ))}
              </form>
            )}
            {standalone && (
              <p>
                Standalone · {standalone.status} · billed per {standalone.interval}
                {standalone.cancelAtPeriodEnd ? " · ends after this period" : ""}
              </p>
            )}
            {billing.data.complianceAccess === "sync" && (
              <p>
                Included with your Sync &amp; Mesh subscription.
                {subscribed && " Manage your separate subscription below to avoid paying twice."}
              </p>
            )}
            {!complianceDatabaseUrl() ? (
              <p>The Compliance workspace is unavailable on this deployment.</p>
            ) : billing.data.complianceAccess ? (
              <form action={selectComplianceWorkspace}>
                <button className="underline" type="submit">
                  Open personal Compliance workspace
                </button>
                {billing.data.complianceTeamId && (
                  <button
                    name="workspace"
                    value={"team:" + billing.data.complianceTeamId}
                    type="submit"
                    className="ml-4 underline"
                  >
                    Open team workspace
                  </button>
                )}
              </form>
            ) : !subscribed && canCheckout && billing.data.complianceIntervals?.length ? (
              <BillingActions
                hasStripeCustomer={false}
                checkoutAvailable
                complianceIntervals={billing.data.complianceIntervals}
              />
            ) : (
              <p>
                {subscribed
                  ? "Waiting for payment confirmation."
                  : "Standalone checkout is currently unavailable."}
              </p>
            )}
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-3">
            <div className="grid gap-1.5">
              <CardTitle>Sync &amp; Mesh access</CardTitle>
              <CardDescription>Current access state reported by the backend.</CardDescription>
            </div>
            {billing.ok ? <EntitlementStateBadge state={billing.data.entitlement.state} /> : null}
          </div>
        </CardHeader>
        <CardContent>
          {billing.ok ? (
            <div className="space-y-2 text-sm text-muted-foreground">
              <p>{entitlementSummary(billing.data.entitlement)}</p>
              {billing.data.entitlement.capabilities.syncWrite ? (
                <p>
                  In Mezair, open Settings → Sync &amp; Mesh and sign in with this account to connect a
                  device.
                </p>
              ) : null}
            </div>
          ) : billing.code === "not-found" ? (
            <p className="text-sm text-muted-foreground">
              <Link href="/waitlist" className="underline underline-offset-4">
                Join the waitlist
              </Link>{" "}
              to request access. If you already have an invitation, finish signup with the email address it
              was sent to.
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {hostedFailureMessage(billing.code, billing.status)}
            </p>
          )}
        </CardContent>
      </Card>

      {billing.ok && billing.data.teamSponsorship !== null ? (
        <Card>
          <CardHeader>
            <CardTitle>Organisation subscription</CardTitle>
            <CardDescription>
              {billing.data.complianceTeamId ? "Hosted access funded by" : "Subscription for"}{" "}
              {billing.data.teamSponsorship.organizationName}.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium text-muted-foreground">Status</dt>
                <dd className="mt-0.5">{billing.data.teamSponsorship.status}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted-foreground">Billing interval</dt>
                <dd className="mt-0.5">
                  {billing.data.teamSponsorship.interval === "year" ? "Annual" : "Monthly"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted-foreground">Period ends</dt>
                <dd className="mt-0.5">{formatDate(billing.data.teamSponsorship.currentPeriodEnd) ?? "—"}</dd>
              </div>
              {billing.data.teamSponsorship.cancelAtPeriodEnd ? (
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Cancellation</dt>
                  <dd className="mt-0.5">Scheduled at the end of this period.</dd>
                </div>
              ) : null}
            </dl>
            <p className="text-xs leading-5 text-muted-foreground">
              Organisation owners can manage billing on the{" "}
              <Link href="/account/organizations" className="underline underline-offset-4">
                organisation account page
              </Link>
              .
            </p>
          </CardContent>
        </Card>
      ) : null}

      {billing.ok ? (
        <Card>
          <CardHeader>
            <CardTitle>Personal Sync &amp; Mesh</CardTitle>
            <CardDescription>
              {billing.data.subscription === null
                ? canCheckout
                  ? subscribed
                    ? "Review your current plan or switch to personal Sync & Mesh."
                    : "Choose monthly or annual billing. You can enter a beta promotion code in Stripe Checkout."
                  : "You don’t have a personal Sync & Mesh subscription."
                : "Manage your Mezair-hosted Sync & Mesh subscription."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {billing.data.subscription !== null ? (
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Plan record</dt>
                  <dd className="mt-0.5 font-mono text-xs">{billing.data.subscription.planKey}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Billing interval</dt>
                  <dd className="mt-0.5">{billing.data.subscription.interval}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Status</dt>
                  <dd className="mt-0.5 font-mono text-xs">{billing.data.subscription.status}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Period ends</dt>
                  <dd className="mt-0.5">{formatDate(billing.data.subscription.currentPeriodEnd) ?? "—"}</dd>
                </div>
                {billing.data.subscription.cancelAtPeriodEnd ? (
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-medium text-muted-foreground">Cancellation</dt>
                    <dd className="mt-0.5">Scheduled at the end of this period.</dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
            {billing.data.pendingCheckout !== null ? (
              <p className="text-sm text-muted-foreground">
                A checkout is unfinished. Access starts only after payment is confirmed.
              </p>
            ) : null}
            <BillingActions
              upgrading={Boolean(subscribed && billing.data.complianceAccess === "standalone")}
              checkoutAvailable={
                canCheckout &&
                (!subscribed ||
                  (standalone?.status === "active" &&
                    !standalone.cancelAtPeriodEnd &&
                    billing.data.complianceAccess === "standalone"))
              }
              hasSubscription={
                billing.data.subscription !== null &&
                (!["canceled", "incomplete_expired"].includes(billing.data.subscription.status) ||
                  billing.data.entitlement.fundedBy === "personal")
              }
              hasStripeCustomer={
                !!standalone || billing.data.subscription !== null || billing.data.pendingCheckout !== null
              }
            />
            {needsSubscription && !canCheckout ? (
              <p className="text-sm text-muted-foreground">
                Your account is ready. Checkout is currently unavailable.
              </p>
            ) : null}
            {billing.data.lastReconcileAt !== null || billing.data.lastWebhookAt !== null ? (
              <p className="text-xs text-muted-foreground">
                Billing history refreshed: {formatDate(billing.data.lastReconcileAt) ?? "never"} · Last
                provider event: {formatDate(billing.data.lastWebhookAt) ?? "never"}
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
