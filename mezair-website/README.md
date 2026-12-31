# Mezair Website

This is the standalone Next.js website for the Mezair open source projects:

- **Mezair Desktop**, a local workspace for repo-aware agent delivery work.
- **Mezair Registry**, an npm registry gateway for dependency policy and analysis.
- **Mezair Node Base**, a hardened Node devcontainer image for safer installs.
- **Mezair Cloud**, a local-first runtime and adapter toolchain for typed Cells, Agents, generated manifests, and inspectable deployment plans.

The site is markdown-first. Product documentation lives in `content/docs`, is grouped by product folder, and is rendered through the generated docs route. Write for OSS users who want to clone the repo, run the tools, inspect the boundaries, and decide whether the current alpha surface is useful.

## Local Development

Install dependencies with lifecycle scripts disabled:

```bash
pnpm install --ignore-scripts
```

Run the site:

```bash
pnpm dev
```

Validate before publishing:

```bash
pnpm build
pnpm typecheck
```

## Website analytics

PostHog replaces the previous Vercel Analytics integration. Configure
`NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` and `NEXT_PUBLIC_POSTHOG_HOST` in `.env.local`
and the hosting provider before building. Use the project's public ingestion
token and regional ingestion host, never a personal API key. Missing configuration
disables analytics and its consent controls.

The site asks before initializing PostHog. Visitors can decline or change their
choice through **Analytics preferences** in the footer, and `/privacy` explains what
is collected. Do Not Track and Global Privacy Control suppress collection. A choice
lasts 180 days. Bump `CONSENT_VERSION` in `lib/analytics-policy.ts`, and update
`/privacy`, whenever the site starts collecting something new: that asks everyone
who accepted again, while refusals carry over.

PostHog keeps this project's events for 12 months. That setting also covers Mezair
Desktop events. If it changes, update `/privacy` to match.

With consent, PostHog keeps a random ID in `localStorage` (no cookies) so returning
visits can be recognised. Declining deletes it. There are no person profiles, and
autocapture, replay, heatmaps, surveys, exception capture and remote configuration
stay off.

`lib/analytics-policy.ts` lists every event and the only properties each may carry.
Everything else, including what the SDK adds, is removed before transmission.

| Event | Properties | Sent when |
| --- | --- | --- |
| `$pageview`, `$pageleave` | time on page, scroll depth | A public page opens or closes |
| `$web_vitals` | LCP, INP, CLS, FCP | The browser reports them, if analytics was already allowed when the page loaded |
| `download_clicked` | `platform`, `location` | A release link is clicked |
| `waitlist_clicked` | `location` | A waitlist button is clicked |
| `waitlist_completed` | none | Someone finishes signing in from the waitlist, including existing users |
| `outbound_clicked` | `destination` (host only), `location` | Any other external link is clicked |
| `feature_selected`, `mesh_chapter_selected`, `plan_expanded`, `faq_opened` | `item`, `location` | The control is opened |
| `docs_search_performed` | `query` or `query_withheld`, `results` | A search settles |
| `docs_search_result_opened` | the above, `rank`, `result` | A result is chosen |
| `code_copied` | `kind`, `language` | A docs copy button is used |
| `docs_not_found` | none | A docs address has no page. The address is not sent |

Every event also carries the clean page URL, `content_group`, referring site, UTM
labels, browser and OS names, device type, window size, language and time zone.
Search terms that look like emails, URLs, keys or long numbers are withheld.
Only marketing pages and published docs are measured. `waitlist_completed` reports
`/waitlist` and `docs_not_found` reports `/docs/not-found`, not the real address.

To track another control, add its event to the allowlist, then set
`data-analytics-event` and a fixed `data-analytics-item` on it.

In the PostHog project, turn on **Discard client IP data**. The site also sends a
placeholder address and disables GeoIP.

### Dashboards

`pnpm posthog:dashboards` lists four dashboards: traffic, downloads and waitlist,
docs, and engagement and speed. To create or update them:

```bash
POSTHOG_PROJECT_ID=... POSTHOG_PERSONAL_API_KEY=... pnpm posthog:dashboards --apply
```

The personal key needs dashboard and insight read/write scopes. Keep it out of the
site's env files. Counts cover consenting visitors, not everyone, and a download
click is not an install.

Run `pnpm test:analytics` to check exclusions, allowlists, consent and that the
dashboards only use data the site sends. Desktop event names and setup
are documented in `../mezair-app/docs/analytics.md`.

## Documentation

Docs are discovered from Markdown frontmatter:

```yaml
title: Mezair Desktop
navTitle: Overview
description: The local desktop workspace for repo-aware agent delivery work.
product: Mezair Desktop
section: Basics
order: 100
```

Use concrete commands, architecture, setup paths, and honest alpha notes. If a claim needs a receipt, put the receipt in the docs.

## Public Links

Repository links can be configured with:

```bash
NEXT_PUBLIC_MEZAIR_APP_REPO_URL=https://github.com/your-org/mezair-app
NEXT_PUBLIC_MEZAIR_REGISTRY_REPO_URL=https://github.com/your-org/mezair-registry
NEXT_PUBLIC_MEZAIR_CLOUD_REPO_URL=https://github.com/your-org/mezair-cloud
```

## Vercel website configuration

The public website is **https://mezair.dev**. The existing Vercel project is
`anvil-stack` (`prj_IHYsp7hU6kPpHobt3YebxdZ6kpjP`) in the
`anthonyhumphreys` team. Its Git integration follows
`anthonyhumphreys/mezair`, with `main` as the production branch.

Set the project **Root Directory** to `mezair-website`; each workspace has its
own lockfile, so install and build from that directory. The Root Directory is
a Vercel project setting, not a Next.js configuration field. Attach
`mezair.dev` to the production environment and set
`NEXT_PUBLIC_SITE_URL=https://mezair.dev` for sitemap and robots output.
Public page metadata uses this same canonical origin.

The public hostname does not select a backend environment. Keep the existing
`MEZAIR_DEPLOYMENT_ENV` selection and use a callback registered with its WorkOS
application before enabling sign-in on a different hostname.

## Staging and Production

`MEZAIR_DEPLOYMENT_ENV` selects the WorkOS and hosted backend used by the site. It accepts only
`staging` or `production`; when unset it defaults to `staging` for existing local and staging
deployments. It is independent of `NODE_ENV` and `VERCEL_ENV`, so a Vercel production slot can
continue serving the staging WorkOS and Cloudflare backend until the production services are ready.

Configure the selected environment's `MEZAIR_STAGING_*` or `MEZAIR_PRODUCTION_*` variables from
`.env.example`. Production builds require all production WorkOS and backend values, reject WorkOS
staging API keys, and never fall back to the legacy unscoped or staging variables. The production
WorkOS redirect URI and backend origin must use HTTPS. Keep separate build-time values per
environment: Next.js embeds the public WorkOS redirect URI when the site is built.

The existing unscoped variables (`WORKOS_API_KEY`, `WORKOS_CLIENT_ID`,
`WORKOS_COOKIE_PASSWORD`, `NEXT_PUBLIC_WORKOS_REDIRECT_URI`, `MEZAIR_BACKEND_ORIGIN`,
`MEZAIR_HOSTED_KEY_ID`, and `MEZAIR_HOSTED_SERVICE_SECRET`) remain staging-only fallbacks for older
local and staging deployments. Migrate the current WorkOS and Cloudflare credentials into the
staging-scoped names when convenient.

## Status

The website is the public home for Mezair's OSS work. Keep it sharp, readable, and allergic to vendor theatre.
