/**
 * What website analytics may send. Everything here is pure so
 * scripts/analytics.test.mjs can check it without a browser.
 */
const PUBLIC_PAGES = new Set([
  "/",
  "/pricing",
  "/sync",
  "/products/compliance",
  "/what-does-mezair-mean",
  "/privacy",
  "/docs",
  ...(process.env.DOCS_SLUGS ?? "").split(" ").map((slug) => `/docs/${slug}`)
]);

/** Unpublished paths, account/auth/share URLs, query strings and fragment keys never enter analytics. */
export function publicAnalyticsUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (!PUBLIC_PAGES.has(url.pathname)) return null;
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

/** Groups pages for breakdowns: "home", "pricing", "docs", "docs/desktop". */
export function contentGroup(pathname: string): string {
  if (pathname === "/") return "home";
  const [first, second] = pathname.split("/").filter(Boolean);
  return first === "docs" && second ? `docs/${second}` : (first ?? "home");
}

export function downloadPlatform(value: string): "mac" | "windows" | "linux" | "releases" | null {
  try {
    const url = new URL(value);
    if (
      url.hostname !== "github.com" ||
      !url.pathname.startsWith("/anthonyhumphreys/mezair/releases")
    )
      return null;
    if (/\.(dmg|zip)$/i.test(url.pathname)) return "mac";
    if (/\.exe$/i.test(url.pathname)) return "windows";
    if (/\.(AppImage|deb|pacman)$/i.test(url.pathname)) return "linux";
    if (
      url.pathname === "/anthonyhumphreys/mezair/releases" ||
      url.pathname === "/anthonyhumphreys/mezair/releases/latest"
    )
      return "releases";
    return null;
  } catch {
    return null;
  }
}

/** The event a link click records, if any. Full target URLs are never kept. */
export function linkEvent(
  href: string,
  origin: string
): { event: WebsiteEvent; properties: Record<string, string> } | null {
  const platform = downloadPlatform(href);
  if (platform) return { event: "download_clicked", properties: { platform } };
  try {
    const url = new URL(href);
    if (url.origin === origin)
      return url.pathname === "/waitlist" ? { event: "waitlist_clicked", properties: {} } : null;
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return { event: "outbound_clicked", properties: { destination: url.hostname } };
  } catch {
    return null;
  }
}

/** Search terms are useful, but people paste things into search boxes. Withhold anything that could identify someone. */
export function safeSearchTerm(value: string): string | null {
  const term = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (term.length < 2 || term.length > 60) return null;
  if (!/^[\p{L}\p{N} .&+#'_-]+$/u.test(term)) return null;
  if (/\d{5,}/.test(term) || /\d[\d .-]{6,}\d/.test(term)) return null;
  if (/\b(sk|pk|rk|ghp|github_pat|xox[a-z])[-_]/.test(term)) return null;
  if (/\b(sk|pk|rk|phc|phx|gh[opsu]|github_pat|xox[a-z]|akia|eyj)[-_a-z0-9]*\d/.test(term)) return null;
  return term.split(" ").some((word) => word.length > 30) ? null : term;
}

const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;

/**
 * Where a visit came from: the referring site (never its path or query) and
 * plain campaign labels. Ad click IDs are not read.
 */
export function attribution(pageUrl: string, referrer: string): Record<string, string> {
  const result: Record<string, string> = { $referrer: "$direct", $referring_domain: "$direct" };
  try {
    const url = new URL(referrer);
    if (url.protocol === "https:" || url.protocol === "http:") {
      result.$referrer = `${url.origin}/`;
      result.$referring_domain = url.host;
    }
  } catch {
    // No referrer, or one we can't parse: a direct visit.
  }
  try {
    const params = new URL(pageUrl).searchParams;
    for (const key of UTM_KEYS) {
      const value = params.get(key)?.trim().toLowerCase();
      if (value && /^[a-z0-9][a-z0-9 ._+-]{0,63}$/.test(value) && !/\d{9,}/.test(value)) result[key] = value;
    }
  } catch {
    // Leave campaign labels out.
  }
  return result;
}

type Check = (value: unknown) => boolean;
const slug: Check = (value) => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,79}$/.test(value);
const number: Check = (value) => typeof value === "number" && Number.isFinite(value);
const flag: Check = (value) => typeof value === "boolean";
const oneOf = (...values: string[]): Check => (value) => values.includes(value as string);
const searchTerm: Check = (value) => typeof value === "string" && safeSearchTerm(value) === value;
const publicPath: Check = (value) =>
  typeof value === "string" && publicAnalyticsUrl(`https://mezair.invalid${value}`) !== null;

const engagement: Record<string, Check> = {
  $prev_pageview_id: (value) => typeof value === "string" && value.length <= 64,
  $prev_pageview_pathname: publicPath,
  $prev_pageview_duration: number,
  $prev_pageview_last_scroll_percentage: number,
  $prev_pageview_max_scroll_percentage: number,
  $prev_pageview_last_content_percentage: number,
  $prev_pageview_max_content_percentage: number
};

/** Every event the website can send, and the only properties each may carry. */
const EVENTS = {
  $pageview: engagement,
  $pageleave: engagement,
  $web_vitals: {
    $web_vitals_LCP_value: number,
    $web_vitals_INP_value: number,
    $web_vitals_CLS_value: number,
    $web_vitals_FCP_value: number
  },
  download_clicked: { platform: oneOf("mac", "windows", "linux", "releases"), location: slug },
  waitlist_clicked: { location: slug },
  waitlist_completed: {},
  outbound_clicked: {
    destination: (value) => typeof value === "string" && /^[a-z0-9.-]{1,100}$/.test(value),
    location: slug
  },
  feature_selected: { item: slug, location: slug },
  mesh_chapter_selected: { item: slug, location: slug },
  plan_expanded: { item: slug, location: slug },
  faq_opened: { item: slug, location: slug },
  docs_search_performed: { query: searchTerm, query_withheld: flag, results: number },
  docs_search_result_opened: { query: searchTerm, query_withheld: flag, rank: number, result: publicPath },
  code_copied: { kind: oneOf("code", "prompt"), language: slug },
  docs_not_found: {}
} satisfies Record<string, Record<string, Check>>;

export type WebsiteEvent = keyof typeof EVENTS;

export function isWebsiteEvent(value: unknown): value is WebsiteEvent {
  return typeof value === "string" && Object.hasOwn(EVENTS, value);
}

/** SDK properties worth keeping. Exact versions and screen sizes are left out because they help fingerprint a browser. */
const CONTEXT = [
  "token",
  "distinct_id",
  "$session_id",
  "$window_id",
  "$pageview_id",
  "$browser",
  "$os",
  "$device_type",
  "$viewport_width",
  "$viewport_height",
  "$browser_language_prefix",
  "$timezone",
  "$lib",
  "$lib_version"
];

/** Events recorded on a page whose own address must not be sent. */
const REPORTED_AS: Partial<Record<WebsiteEvent, string>> = {
  waitlist_completed: "/waitlist",
  docs_not_found: "/docs/not-found"
};

/**
 * Rebuilds an event's properties from the allowlists above. Returns null when
 * the event or its page may not be sent, so SDK additions cannot leak through.
 */
export function websiteEventProperties(
  event: unknown,
  properties: Record<string, unknown>,
  source: Record<string, string> = {}
): Record<string, unknown> | null {
  if (!isWebsiteEvent(event)) return null;
  let url = publicAnalyticsUrl(String(properties.$current_url ?? ""));
  const standIn = REPORTED_AS[event];
  if (standIn) {
    try {
      url = new URL(standIn, String(properties.$current_url)).toString();
    } catch {
      return null;
    }
  }
  if (!url) return null;
  const { pathname, host } = new URL(url);
  const result: Record<string, unknown> = {};
  for (const key of CONTEXT) {
    const value = properties[key];
    if (typeof value === "string" || typeof value === "number") result[key] = value;
  }
  for (const [key, check] of Object.entries<Check>(EVENTS[event])) {
    if (check(properties[key])) result[key] = properties[key];
  }
  return {
    ...result,
    ...source,
    $current_url: url,
    $pathname: pathname,
    $host: host,
    content_group: contentGroup(pathname),
    surface: "website",
    $process_person_profile: false,
    $geoip_disable: true,
    // Stops ingestion filling in the address of the connection.
    $ip: "0.0.0.0"
  };
}

/** Bump when we start collecting something new: earlier consent did not cover it. */
export const CONSENT_VERSION = 2;
const CONSENT_LIFETIME_MS = 180 * 24 * 60 * 60 * 1000;
export type AnalyticsChoice = "accepted" | "declined";

export function serializeConsent(choice: AnalyticsChoice, now: number): string {
  return JSON.stringify({ version: CONSENT_VERSION, choice, at: now });
}

/** The stored choice, or null when we need to ask (again). */
export function readConsent(stored: string | null, now: number): AnalyticsChoice | null {
  if (!stored) return null;
  // Version 1 stored a bare word. It covered fewer events, so only a refusal carries over.
  if (stored === "declined") return "declined";
  try {
    const value = JSON.parse(stored) as { version?: unknown; choice?: unknown; at?: unknown } | null;
    if (!value || typeof value.at !== "number" || now - value.at > CONSENT_LIFETIME_MS) return null;
    if (value.choice === "declined") return "declined";
    return value.choice === "accepted" && value.version === CONSENT_VERSION ? "accepted" : null;
  } catch {
    return null;
  }
}
