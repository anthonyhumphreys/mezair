"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useReportWebVitals } from "next/web-vitals";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isWebsiteEvent, linkEvent, publicAnalyticsUrl } from "@/lib/analytics-policy";
import {
  ANALYTICS_CHANGED,
  ANALYTICS_PREFERENCES,
  analyticsAllowed,
  analyticsConfigured,
  analyticsConsent,
  captureDocsNotFound,
  captureWaitlistReturn,
  captureWebsiteEvent,
  leavePublicPages,
  privacySignal,
  saveAnalyticsConsent,
  syncWebsiteAnalytics
} from "@/lib/website-analytics";

function subscribe(listener: () => void) {
  const onStorage = () => {
    syncWebsiteAnalytics();
    listener();
  };
  window.addEventListener(ANALYTICS_CHANGED, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(ANALYTICS_CHANGED, listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function AnalyticsPreferencesButton({
  className = "hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
}: {
  className?: string;
}) {
  if (!analyticsConfigured()) return null;
  return (
    <button
      type="button"
      className={className}
      onClick={() => window.dispatchEvent(new Event(ANALYTICS_PREFERENCES))}
    >
      Analytics preferences
    </button>
  );
}

export function TrackDocsNotFound() {
  useEffect(() => captureDocsNotFound(), []);
  return null;
}

const VITALS = new Set(["LCP", "INP", "CLS", "FCP"]);
// Vitals describe the page that loaded, even if the visitor has since moved on.
const loadedPage = typeof window === "undefined" ? "" : window.location.href;
// Timings from before someone allowed analytics are not ours to send.
const allowedAtLoad = typeof window !== "undefined" && analyticsAllowed();

function reportVital(metric: { name: string; value: number; navigationType?: string }) {
  if (!allowedAtLoad || !VITALS.has(metric.name) || metric.navigationType === "soft-navigation") return;
  captureWebsiteEvent("$web_vitals", { [`$web_vitals_${metric.name}_value`]: metric.value }, loadedPage);
}

/** Which part of the page a click came from: header, footer, hero, a section's id, or content. */
function clickLocation(element: Element): string {
  if (element.closest("header")) return "header";
  if (element.closest("footer")) return "footer";
  const id = element.closest("section[id], article[id]")?.id;
  if (id) return id;
  if (element.closest(".hero")) return "hero";
  return element.closest(".close") ? "close" : "content";
}

function trackClick(event: MouseEvent) {
  if (!(event.target instanceof Element) || event.button > 1) return;
  const link = event.target.closest("a[href]");
  if (link instanceof HTMLAnchorElement) {
    const match = linkEvent(link.href, window.location.origin);
    if (match) captureWebsiteEvent(match.event, { ...match.properties, location: clickLocation(link) });
    return;
  }
  // Controls opt in with data-analytics-event and a fixed data-analytics-item.
  const control = event.target.closest<HTMLElement>("[data-analytics-event]");
  const name = control?.dataset.analyticsEvent;
  if (!control || !isWebsiteEvent(name)) return;
  // A summary's click fires before it toggles, so an open one is about to close.
  if (control.tagName === "SUMMARY" && control.closest("details")?.open) return;
  captureWebsiteEvent(name, { item: control.dataset.analyticsItem, location: clickLocation(control) });
}

export function PrivateAnalytics() {
  const pathname = usePathname();
  // "pending" until hydration, so a saved choice never flashes the question.
  const consent = useSyncExternalStore(subscribe, analyticsConsent, () => "pending" as const);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const lastPage = useRef<string | null>(null);
  useReportWebVitals(reportVital);

  useEffect(() => {
    const open = () => setPreferencesOpen(true);
    window.addEventListener(ANALYTICS_PREFERENCES, open);
    return () => window.removeEventListener(ANALYTICS_PREFERENCES, open);
  }, []);

  useEffect(() => {
    if (consent !== "accepted") {
      lastPage.current = null;
      return;
    }
    if (pathname.startsWith("/account")) captureWaitlistReturn();
    const url = publicAnalyticsUrl(window.location.href);
    if (url !== lastPage.current) {
      if (url) captureWebsiteEvent("$pageview");
      else if (lastPage.current) leavePublicPages(lastPage.current);
      lastPage.current = url;
    }
  }, [pathname, consent]);

  useEffect(() => {
    if (consent !== "accepted") return;
    document.addEventListener("click", trackClick, true);
    document.addEventListener("auxclick", trackClick, true);
    return () => {
      document.removeEventListener("click", trackClick, true);
      document.removeEventListener("auxclick", trackClick, true);
    };
  }, [consent]);

  if (consent === "pending" || !analyticsConfigured()) return null;
  const blocked = privacySignal();
  // Only public pages ask. The footer button opens this anywhere.
  if (!preferencesOpen && (consent !== null || blocked || !publicAnalyticsUrl(`https://mezair.invalid${pathname}`)))
    return null;

  const choose = (choice: "accepted" | "declined") => {
    saveAnalyticsConsent(choice);
    setPreferencesOpen(false);
  };
  const button =
    "min-h-11 rounded-md border border-foreground/40 px-4 text-sm font-semibold hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring";
  return (
    <section
      aria-label="Website analytics preferences"
      data-initial-consent={!preferencesOpen || undefined}
      className={`inset-x-4 bottom-4 z-50 mx-auto max-w-2xl border border-border bg-background p-4 text-foreground sm:rounded-xl sm:p-5 sm:shadow-lg ${preferencesOpen ? "fixed max-h-[85dvh] overflow-auto rounded-xl" : "sm:fixed"}`}
    >
      <p className="font-display text-xl">Can we count your visit?</p>
      {blocked ? (
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          Your browser sends Do Not Track or Global Privacy Control, so analytics stays off here.{" "}
          <Link href="/privacy" className="text-foreground underline underline-offset-4">What we would collect</Link>
        </p>
      ) : (
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          If you allow it, we keep a random ID in this browser and use PostHog in the EU to see which pages, docs
          searches and buttons people use. No ads, screen recordings or account details.{" "}
          <Link href="/privacy" className="text-foreground underline underline-offset-4">What we collect</Link>
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        {blocked ? (
          <button type="button" onClick={() => setPreferencesOpen(false)} className={button}>Close</button>
        ) : (
          <>
            <button type="button" onClick={() => choose("accepted")} className={button}>Allow analytics</button>
            <button type="button" onClick={() => choose("declined")} className={button}>Decline analytics</button>
          </>
        )}
      </div>
      {preferencesOpen && !blocked && consent ? (
        <p className="mt-3 text-sm text-muted-foreground">
          Analytics is {consent === "accepted" ? "on" : "off"} in this browser.
        </p>
      ) : null}
    </section>
  );
}
