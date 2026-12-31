import posthog from "posthog-js";
import {
  attribution,
  publicAnalyticsUrl,
  readConsent,
  safeSearchTerm,
  serializeConsent,
  websiteEventProperties,
  type AnalyticsChoice,
  type WebsiteEvent
} from "./analytics-policy";

const CONSENT_KEY = "mezair:website-analytics";
const WAITLIST_KEY = "mezair:waitlist-started";
export const ANALYTICS_CHANGED = "mezair:analytics-changed";
export const ANALYTICS_PREFERENCES = "mezair:analytics-preferences";
export type AnalyticsConsent = AnalyticsChoice | null;
let initialized = false;
let running = false;
// Read once, before client navigation changes the address. Held in memory only; nothing is sent without consent.
const source = typeof window === "undefined" ? {} : attribution(window.location.href, document.referrer);

export function analyticsConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN && process.env.NEXT_PUBLIC_POSTHOG_HOST
  );
}

export function analyticsConsent(): AnalyticsConsent {
  try {
    return readConsent(window.localStorage.getItem(CONSENT_KEY), Date.now());
  } catch {
    return null;
  }
}

/** Do Not Track or Global Privacy Control. Either one overrides a stored "accepted". */
export function privacySignal(): boolean {
  return (
    navigator.doNotTrack === "1" ||
    Boolean((navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl)
  );
}

export function analyticsAllowed(): boolean {
  return analyticsConfigured() && analyticsConsent() === "accepted" && !privacySignal();
}

/** Removes the random visitor ID and session data PostHog keeps in this browser. */
function clearStoredAnalytics(): void {
  const prefix = `ph_${process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN}`;
  try {
    for (const storage of [window.localStorage, window.sessionStorage]) {
      for (const key of Object.keys(storage)) if (key.startsWith(prefix)) storage.removeItem(key);
    }
    window.sessionStorage.removeItem(WAITLIST_KEY);
  } catch {
    // Storage is blocked, so there is nothing stored.
  }
}

function stopWebsiteAnalytics(): void {
  if (running) {
    running = false;
    posthog.reset(true);
    posthog.set_config({ disable_persistence: true, capture_pageleave: false });
  }
  clearStoredAnalytics();
}

/** Brings the SDK into line with the stored choice, including one made in another tab. */
export function syncWebsiteAnalytics(): void {
  if (!analyticsConfigured()) return;
  if (!analyticsAllowed()) stopWebsiteAnalytics();
  else if (publicAnalyticsUrl(window.location.href)) startWebsiteAnalytics();
}

function startWebsiteAnalytics(): void {
  if (running) return;
  if (initialized) {
    posthog.set_config({ disable_persistence: false, capture_pageleave: true });
    running = true;
    return;
  }
  try {
    posthog.init(process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN!, {
      api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST!,
      defaults: "2026-08-30",
      // A random ID in this browser only: no cookies, nothing shared across subdomains.
      persistence: "localStorage",
      person_profiles: "never",
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: true,
      capture_performance: false,
      capture_dead_clicks: false,
      capture_heatmaps: false,
      capture_exceptions: false,
      save_referrer: false,
      save_campaign_params: false,
      disable_session_recording: true,
      disable_surveys: true,
      advanced_disable_flags: true,
      disable_external_dependency_loading: true,
      disable_capture_url_hashes: true,
      respect_dnt: true,
      ip: false,
      request_batching: false,
      get_current_url: () => publicAnalyticsUrl(window.location.href) ?? window.location.origin,
      before_send: (event) => {
        if (!event || !analyticsAllowed()) return null;
        const properties = websiteEventProperties(event.event, event.properties, source);
        if (!properties) return null;
        event.properties = properties;
        delete event.$set;
        delete event.$set_once;
        return event;
      }
    });
    initialized = true;
    running = true;
  } catch {
    console.warn("[Analytics] Could not initialize website analytics.");
  }
}

export function saveAnalyticsConsent(consent: AnalyticsChoice): void {
  try {
    window.localStorage.setItem(CONSENT_KEY, serializeConsent(consent, Date.now()));
  } catch {
    return;
  }
  syncWebsiteAnalytics();
  window.dispatchEvent(new Event(ANALYTICS_CHANGED));
}

export function captureWebsiteEvent(
  event: WebsiteEvent,
  properties: Record<string, string | number | boolean | undefined> = {},
  page = window.location.href
): void {
  if (!analyticsAllowed()) return;
  const url = publicAnalyticsUrl(page);
  if (!url) return;
  startWebsiteAnalytics();
  if (!running) return;
  posthog.capture(event, { ...properties, $current_url: url });
  if (event === "waitlist_clicked") {
    try {
      window.sessionStorage.setItem(WAITLIST_KEY, "1");
    } catch {
      // The click still counts; only the completed step is lost.
    }
  }
}

/** The query as it may be sent, plus whether we withheld it. */
export function searchProperties(query: string): { query?: string; query_withheld: boolean } {
  const term = safeSearchTerm(query);
  return term ? { query: term, query_withheld: false } : { query_withheld: true };
}

/**
 * Closes the waitlist funnel when someone returns signed in. The account page
 * itself, and who signed in, are never sent.
 */
export function captureWaitlistReturn(): void {
  if (!analyticsAllowed()) return;
  try {
    if (!window.sessionStorage.getItem(WAITLIST_KEY)) return;
    window.sessionStorage.removeItem(WAITLIST_KEY);
  } catch {
    return;
  }
  startWebsiteAnalytics();
  if (running) posthog.capture("waitlist_completed", { $current_url: window.location.origin });
}
