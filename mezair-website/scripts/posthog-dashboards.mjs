/**
 * Creates or updates the website dashboards in PostHog.
 *
 *   pnpm posthog:dashboards            print the plan, change nothing
 *   pnpm posthog:dashboards --apply    create or update them
 *
 * --apply needs POSTHOG_PROJECT_ID and POSTHOG_PERSONAL_API_KEY in the shell,
 * with dashboard and insight read/write scopes. Never put that key in an env
 * file the site builds with. Optional: POSTHOG_APP_HOST (https://eu.posthog.com)
 * and POSTHOG_SITE_HOST (mezair.dev).
 *
 * Reruns match on dashboard name plus the tag below, so they update in place
 * and leave dashboards made by hand alone.
 */
import { pathToFileURL } from "node:url";

const TAG = "mezair-website";
const siteHost = process.env.POSTHOG_SITE_HOST ?? "mezair.dev";

const is = (key, ...value) => ({ type: "event", key, operator: "exact", value });
const isSet = (key) => ({ type: "event", key, operator: "is_set", value: "is_set" });
const site = [is("surface", "website"), is("$host", siteHost)];
const viz = (source) => ({ kind: "InsightVizNode", source });
const node = (event, { math = "total", name, properties, ...rest } = {}) => ({
  kind: "EventsNode",
  event,
  math,
  ...(name ? { custom_name: name } : {}),
  ...(properties ? { properties } : {}),
  ...rest
});

function trend(series, { by, display = by ? "ActionsBarValue" : "ActionsLineGraph", interval = "day", from = "-30d", limit = 15 } = {}) {
  return viz({
    kind: "TrendsQuery",
    series,
    interval,
    dateRange: { date_from: from },
    properties: site,
    trendsFilter: { display },
    ...(by ? { breakdownFilter: { breakdown: by, breakdown_type: "event", breakdown_limit: limit } } : {})
  });
}

const funnel = (series, by) =>
  viz({
    kind: "FunnelsQuery",
    series,
    dateRange: { date_from: "-30d" },
    properties: site,
    funnelsFilter: { funnelVizType: "steps", funnelWindowInterval: 14, funnelWindowIntervalUnit: "day" },
    ...(by ? { breakdownFilter: { breakdown: by, breakdown_type: "event", breakdown_limit: 8 } } : {})
  });

const vital = (metric, math = "p75") =>
  node("$web_vitals", { math, math_property: `$web_vitals_${metric}_value`, name: `${metric} (p75)`, properties: [isSet(`$web_vitals_${metric}_value`)] });

const visitors = (options) => node("$pageview", { math: "dau", ...options });

export const dashboards = [
  {
    name: "Website: traffic",
    description: "Who visits, where they come from and whether they return. Consenting visitors only, so read trends and ratios rather than totals.",
    insights: [
      ["Visitors, sessions and page views", trend([visitors({ name: "Visitors" }), node("$pageview", { math: "unique_session", name: "Sessions" }), node("$pageview", { name: "Page views" })])],
      ["Top pages", trend([visitors()], { by: "$pathname", limit: 25 })],
      ["Visitors by area", trend([visitors()], { by: "content_group" })],
      ["Referring sites", trend([visitors()], { by: "$referring_domain" })],
      ["Campaign sources", trend([visitors({ properties: [isSet("utm_source")] })], { by: "utm_source" })],
      ["Campaigns", trend([visitors({ properties: [isSet("utm_campaign")] })], { by: "utm_campaign" })],
      ["Time zones", trend([visitors()], { by: "$timezone" })],
      ["Devices", trend([visitors()], { by: "$device_type" })],
      ["Operating systems", trend([visitors()], { by: "$os" })],
      ["Do visitors come back?", viz({
        kind: "RetentionQuery",
        properties: site,
        retentionFilter: {
          period: "Week",
          totalIntervals: 8,
          retentionType: "retention_first_time",
          targetEntity: { id: "$pageview", type: "events" },
          returningEntity: { id: "$pageview", type: "events" }
        }
      })]
    ]
  },
  {
    name: "Website: downloads and waitlist",
    description: "What turns a visit into a download or a waitlist signup. A download click is not an install.",
    insights: [
      ["Download and waitlist clicks", trend([node("download_clicked", { math: "dau", name: "Downloads" }), node("waitlist_clicked", { math: "dau", name: "Waitlist" })])],
      ["Visit to download", funnel([node("$pageview"), node("download_clicked")])],
      ["Visit to waitlist signup", funnel([node("$pageview"), node("waitlist_clicked"), node("waitlist_completed")])],
      ["Pricing to waitlist signup", funnel([node("$pageview", { properties: [is("$pathname", "/pricing")] }), node("waitlist_clicked"), node("waitlist_completed")])],
      ["Download rate by referring site", funnel([node("$pageview"), node("download_clicked")], "$referring_domain")],
      ["Waitlist rate by referring site", funnel([node("$pageview"), node("waitlist_clicked")], "$referring_domain")],
      ["Downloads by platform", trend([node("download_clicked")], { by: "platform" })],
      ["Which button gets the download", trend([node("download_clicked")], { by: "location" })],
      ["Which button gets the waitlist click", trend([node("waitlist_clicked")], { by: "location" })],
      ["Pages that send people to the waitlist", trend([node("waitlist_clicked")], { by: "$pathname" })],
      ["Links to other sites", trend([node("outbound_clicked")], { by: "destination" })]
    ]
  },
  {
    name: "Website: docs",
    description: "What people look for, what they can't find and which guides they act on.",
    insights: [
      ["Docs readers by product", trend([visitors({ properties: [{ type: "event", key: "$pathname", operator: "icontains", value: "/docs" }] })], { by: "content_group" })],
      ["Searches with no results", trend([node("docs_search_performed", { properties: [is("results", 0), isSet("query")] })], { by: "query", limit: 25 })],
      ["Top searches", trend([node("docs_search_performed", { properties: [isSet("query")] })], { by: "query", limit: 25 })],
      ["Search to result", funnel([node("docs_search_performed"), node("docs_search_result_opened")])],
      ["Results people open", trend([node("docs_search_result_opened")], { by: "result" })],
      ["Agent prompts copied", trend([node("code_copied", { properties: [is("kind", "prompt")] })], { by: "$pathname" })],
      ["Commands and code copied", trend([node("code_copied", { properties: [is("kind", "code")] })], { by: "$pathname" })],
      ["Missing pages by referring site", trend([node("docs_not_found")], { by: "$referring_domain", limit: 25 })],
      ["Docs to download", funnel([node("$pageview", { properties: [{ type: "event", key: "$pathname", operator: "icontains", value: "/docs" }] }), node("download_clicked")])]
    ]
  },
  {
    name: "Website: engagement and speed",
    description: "How far people read, what they interact with and how fast pages feel. Good: LCP under 2500 ms, INP under 200 ms, CLS under 0.1.",
    insights: [
      ["Median seconds on page", trend([node(null, { name: "Seconds", math: "median", math_property: "$prev_pageview_duration", properties: [isSet("$prev_pageview_pathname")] })], { by: "$prev_pageview_pathname" })],
      ["Average scroll depth (0 to 1)", trend([node(null, { name: "Depth", math: "avg", math_property: "$prev_pageview_max_content_percentage", properties: [isSet("$prev_pageview_pathname")] })], { by: "$prev_pageview_pathname" })],
      ["Homepage features chosen", trend([node("feature_selected")], { by: "item" })],
      ["Mesh walkthrough chapters", trend([node("mesh_chapter_selected")], { by: "item" })],
      ["Plans expanded", trend([node("plan_expanded")], { by: "item" })],
      ["Pricing questions opened", trend([node("faq_opened")], { by: "item" })],
      ["Loading and response, ms", trend([vital("LCP"), vital("INP"), vital("FCP")])],
      ["Layout shift", trend([vital("CLS")])],
      ["Slowest pages, LCP ms", trend([vital("LCP")], { by: "$pathname" })],
      ["Least stable pages, CLS", trend([vital("CLS")], { by: "$pathname" })]
    ]
  }
];

async function apply() {
  const { POSTHOG_PROJECT_ID: project, POSTHOG_PERSONAL_API_KEY: key } = process.env;
  if (!project || !key) throw new Error("Set POSTHOG_PROJECT_ID and POSTHOG_PERSONAL_API_KEY to use --apply.");
  const base = new URL(`/api/projects/${encodeURIComponent(project)}/`, process.env.POSTHOG_APP_HOST ?? "https://eu.posthog.com");

  async function request(method, path, body) {
    const response = await fetch(new URL(path, base), {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000)
    });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${(await response.text()).slice(0, 400)}`);
    return response.json();
  }
  async function findOwned(kind, name) {
    const page = await request("GET", `${kind}/?limit=200&search=${encodeURIComponent(name)}`);
    return page.results.find((item) => item.name === name && !item.deleted && item.tags?.includes(TAG));
  }
  async function upsert(kind, body) {
    const existing = await findOwned(kind, body.name);
    return request(existing ? "PATCH" : "POST", existing ? `${kind}/${existing.id}/` : `${kind}/`, { ...body, tags: [TAG] });
  }

  for (const { name, description, insights } of dashboards) {
    const dashboard = await upsert("dashboards", { name, description, pinned: true });
    for (const [title, query] of insights) {
      await upsert("insights", { name: title, query, dashboards: [dashboard.id], saved: true });
    }
    console.log(`${name}: ${insights.length} insights  ${new URL(`/project/${project}/dashboard/${dashboard.id}`, base)}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.includes("--apply")) await apply();
  else {
    for (const { name, insights } of dashboards) console.log(`${name}\n${insights.map(([title]) => `  - ${title}`).join("\n")}`);
    console.log("\nNothing changed. Add --apply to create or update these in PostHog.");
  }
}
