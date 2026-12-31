import assert from "node:assert/strict";
import test from "node:test";

process.env.DOCS_SLUGS = "desktop desktop/quickstart sync";
const {
  attribution,
  contentGroup,
  downloadPlatform,
  linkEvent,
  publicAnalyticsUrl,
  readConsent,
  safeSearchTerm,
  serializeConsent,
  websiteEventProperties
} = await import("../lib/analytics-policy.ts");
const { dashboards } = await import("./posthog-dashboards.mjs");

test("public page views discard query strings and fragment credentials", () => {
  assert.equal(publicAnalyticsUrl("https://mezair.dev/docs/desktop?email=private@example.com#k=secret"), "https://mezair.dev/docs/desktop");
  assert.equal(publicAnalyticsUrl("https://mezair.dev/?token=secret"), "https://mezair.dev/");
});

test("account, auth, shared artifacts and local review pages never enter analytics", () => {
  for (const path of ["/artifacts", "/artifacts/share_123#k=secret", "/artifacts/share_123/sign-in", "/account", "/account/security", "/auth/callback?code=secret", "/callback", "/invite", "/waitlist", "/compliance", "/compliance/projects/1", "/docs/workspace-review-local", "/docs/me@example.com", "/docs/jane-doe", "/unknown-private-route"]) {
    assert.equal(publicAnalyticsUrl(`https://mezair.dev${path}`), null, path);
  }
  assert.equal(publicAnalyticsUrl("not a URL"), null);
});

test("download events contain only a known platform, never the target URL", () => {
  const base = "https://github.com/anthonyhumphreys/mezair/releases/latest";
  assert.equal(downloadPlatform(`${base}/download/Mezair-latest-arm64.dmg`), "mac");
  assert.equal(downloadPlatform(`${base}/download/Mezair.exe`), "windows");
  assert.equal(downloadPlatform(`${base}/download/Mezair.AppImage`), "linux");
  assert.equal(downloadPlatform(base), "releases");
  assert.equal(downloadPlatform("https://example.com/private-file.dmg"), null);
  assert.equal(downloadPlatform("https://github.com/someone/other/releases/latest"), null);
});

test("every public marketing page is measured", () => {
  for (const path of ["/", "/pricing", "/sync", "/products/compliance", "/what-does-mezair-mean", "/privacy", "/docs", "/docs/sync"]) {
    assert.ok(publicAnalyticsUrl(`https://mezair.dev${path}`), path);
  }
  assert.equal(contentGroup("/"), "home");
  assert.equal(contentGroup("/docs/desktop/quickstart"), "docs/desktop");
});

test("events are rebuilt from the allowlist", () => {
  const sent = websiteEventProperties("download_clicked", {
    $current_url: "https://mezair.dev/pricing?email=a@b.com#k=secret",
    distinct_id: "random",
    platform: "mac",
    location: "plan-desktop",
    $raw_user_agent: "agent",
    $initial_referrer: "https://example.com/private",
    title: "Title",
    email: "a@b.com"
  });
  assert.equal(sent.$current_url, "https://mezair.dev/pricing");
  assert.equal(sent.platform, "mac");
  assert.equal(sent.$geoip_disable, true);
  assert.equal(sent.$process_person_profile, false);
  for (const key of ["$raw_user_agent", "$initial_referrer", "title", "email"]) assert.ok(!(key in sent), key);
});

test("unknown events, private pages and malformed values are dropped", () => {
  const page = "https://mezair.dev/docs";
  assert.equal(websiteEventProperties("$autocapture", { $current_url: page }), null);
  assert.equal(websiteEventProperties("toString", { $current_url: page }), null);
  assert.equal(websiteEventProperties("$pageview", { $current_url: "https://mezair.dev/account" }), null);
  const sent = websiteEventProperties("$pageleave", {
    $current_url: page,
    $prev_pageview_pathname: "/account/billing",
    $prev_pageview_duration: 12
  });
  assert.ok(!("$prev_pageview_pathname" in sent));
  assert.equal(sent.$prev_pageview_duration, 12);
  assert.ok(!("item" in websiteEventProperties("faq_opened", { $current_url: page, item: "Free text!" })));
});

test("returning from the waitlist never reports the account page", () => {
  const sent = websiteEventProperties("waitlist_completed", { $current_url: "https://mezair.dev/account/billing?code=x" });
  assert.equal(sent.$current_url, "https://mezair.dev/waitlist");
});

test("a missing docs address is counted but never sent", () => {
  const sent = websiteEventProperties("docs_not_found", { $current_url: "https://mezair.dev/docs/me@example.com" });
  assert.equal(sent.$current_url, "https://mezair.dev/docs/not-found");
  assert.ok(!JSON.stringify(sent).includes("example.com"));
});

test("link clicks record a destination, never the full address", () => {
  const origin = "https://mezair.dev";
  assert.deepEqual(linkEvent(`${origin}/waitlist`, origin), { event: "waitlist_clicked", properties: {} });
  assert.deepEqual(linkEvent("https://github.com/anthonyhumphreys/mezair?x=1", origin), {
    event: "outbound_clicked",
    properties: { destination: "github.com" }
  });
  assert.equal(linkEvent(`${origin}/docs`, origin), null);
  assert.equal(linkEvent("mailto:someone@example.com", origin), null);
});

test("search terms that could identify someone are withheld", () => {
  assert.equal(safeSearchTerm("  Mesh  Jobs "), "mesh jobs");
  assert.equal(safeSearchTerm("mezair-npm-ci-safe"), "mezair-npm-ci-safe");
  for (const term of ["a", "me@example.com", "https://example.com/x", "/Users/me/code", "07700 900123", "4111111111111111", "sk-live-abc123", "sk-proj-abcdefgh", "ghp_a1b2c3", "x".repeat(61)]) {
    assert.equal(safeSearchTerm(term), null, term);
  }
});

test("attribution keeps the referring site and plain campaign labels", () => {
  assert.deepEqual(attribution("https://mezair.dev/?utm_source=Newsletter&utm_campaign=a@b.com&gclid=x", "https://news.example.com/item?id=1"), {
    $referrer: "https://news.example.com/",
    $referring_domain: "news.example.com",
    utm_source: "newsletter"
  });
  assert.equal(attribution("https://mezair.dev/", "").$referring_domain, "$direct");
});

test("consent expires, and earlier consent does not cover new collection", () => {
  const now = 1_800_000_000_000;
  const day = 24 * 60 * 60 * 1000;
  assert.equal(readConsent(null, now), null);
  assert.equal(readConsent("accepted", now), null);
  assert.equal(readConsent("declined", now), "declined");
  assert.equal(readConsent(serializeConsent("accepted", now), now + 179 * day), "accepted");
  assert.equal(readConsent(serializeConsent("accepted", now), now + 181 * day), null);
  assert.equal(readConsent(JSON.stringify({ version: 1, choice: "accepted", at: now }), now), null);
  assert.equal(readConsent("{broken", now), null);
});

test("dashboards only use events and properties the site sends", () => {
  const page = "https://mezair.dev/docs/desktop";
  const samples = {
    platform: "mac", location: "hero", item: "x", destination: "github.com", query: "mesh", query_withheld: false,
    results: 0, result: "/docs/sync", kind: "prompt", utm_source: "a", utm_campaign: "b"
  };
  const titles = new Set();
  for (const { insights } of dashboards) for (const [title, { source }] of insights) {
    assert.ok(!titles.has(title), `duplicate title ${title}`);
    titles.add(title);
    for (const series of source.series ?? []) {
      const event = series.event ?? "$pageleave";
      const keys = [source.breakdownFilter?.breakdown, series.math_property, ...(series.properties ?? []).map((item) => item.key)].filter(Boolean);
      const input = { ...samples, $current_url: page };
      for (const key of keys) input[key] ??= key.includes("pathname") ? "/docs" : 1;
      const sent = websiteEventProperties(event, input, attribution(`${page}?utm_source=a&utm_campaign=b`, ""));
      assert.ok(sent, `${title}: ${event} is not sent`);
      for (const key of keys) assert.ok(key in sent, `${title}: ${event} has no ${key}`);
    }
  }
});
