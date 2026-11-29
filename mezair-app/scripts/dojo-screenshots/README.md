# Dojo screenshots — Mezair workspace

Captures the production `DojoView`, `DojoAnalyticsPanel`, `DojoCoachingPanel`,
`Sidebar`, and `WorkspaceProvider` with an in-memory bridge. No product component
is copied or restyled. Sidebar background activity is stubbed to an empty feed.
The wrapper follows the app shell’s flex and overflow layout.

All metrics, costs, dates of fictional runs, outcomes, evidence identifiers,
coaching text, and recommendation statuses are synthetic. They are not a
measurement or evaluation of the real sessions. Cost values use a fictional
formula, not current provider pricing. Skill names and catalogue URLs come from
`DOJO_SKILL_CATALOG` in `src/main/services/dojo.service.ts`.

## Topic sources inspected on 13 November 2026

Local Codex session metadata and selected final summaries, scoped to the Mezair
repository, supplied these themes:

- The performance and onboarding session begun on 2 November: chat recovery,
  keyboard focus, browser verification and PR #105.
- The desktop launch troubleshooting session begun on 12 November: packaged
  runtime investigation, followed by Simple / Advanced model-picker work.
- The 13 November session about hosted Sync and Mesh readiness.
- The 1 November session about factory work-item providers and automatic intake.
- The 5 November external-bot MCP proposal and encryption boundaries.

Recent local Git commits supplied concrete feature context:

| Commit     | Theme                                                                   |
| ---------- | ----------------------------------------------------------------------- |
| `8084c1e3` | Persistent thread worktrees (#85)                                       |
| `99c21897` | Checkpoints, hunk review, attention slot and keyboard-first chat (#105) |
| `3320fc70` | Homepage, agent-rail model picker and companion capture (#106)          |
| `0c5a2a03` | Progress for API-provider factory generation                            |
| `50ad5682` | Factory-draft and repository-enrichment performance                     |
| `50bb0e8e` | Provider permissions and stale-access fencing (#104)                    |
| `98141a8c` | Desktop 0.7.11 release                                                  |

Raw transcripts, real session IDs, home-directory paths, credentials and personal
messages are not included in the fixture or screenshots. The synthetic workspace
is named Mezair and contains one repository, `mezair`.

## Reproduce

From `mezair-app/`, with the project dependencies already installed:

```sh
pnpm exec vite --config scripts/dojo-screenshots/vite.config.ts
```

In a second terminal:

```sh
node scripts/dojo-screenshots/capture.mjs
node scripts/dojo-screenshots/gallery.mjs
```

The preview is at `http://127.0.0.1:4186/`. Capture output defaults to
`out/dojo-screenshots/`; pass a destination as the first script argument.
The script uses the installed Google Chrome with a temporary profile and the
repository’s CDP helper. Set `CHROME_PATH` for a different Chrome executable.
Images are 3200 × 2200 PNGs from a 1600 × 1100 viewport at 2× scale.

The capture runner checks browser exceptions, console errors, visible alerts,
horizontal overflow, header visibility, and the expanded skill evidence state.
It removes its temporary browser profile after capture. It does not import
sessions into Mezair, run a model, install skills, or update the user’s app data.

The preview’s schedule and follow-through controls update in-memory fixtures.
Review now returns a prepared report. Price and delivery mutations are disabled.
Evidence and conversation links use synthetic IDs and have no backing chat page.

## Captures

1. Performance overview: outcomes, trends, corrections and blockers.
2. Session drilldown: tools, context, usage and observed child-agent activity.
3. Usage and roles: coverage, role consumption and monthly accounting.
4. Coaching and follow-through: observations and before/after correction rates.
5. Crafted skill and evidence: expanded SKILL.md and supporting conversation links.
6. Reusable instructions: curated matches and prompt recommendations.
7. Scheduled reviews: weekly schedule, review window and timezone.
