---
name: Mezair
description: Focused developer mission control for repository-aware work.
colors:
  canvas: '#0b1020'
  surface: '#111827'
  surface-raised: '#172033'
  border: '#33415f'
  text-primary: '#f8fbff'
  text-secondary: '#cbd6e6'
  text-muted: '#95a3b8'
  accent: '#ff8a3d'
  success: '#48d597'
  warning: '#ffd166'
  info: '#5ec8ff'
  error: '#ff6b8a'
typography:
  title:
    fontFamily: 'IBM Plex Sans, system-ui, sans-serif'
    fontSize: '14px'
    fontWeight: 600
    lineHeight: 1.4
  body:
    fontFamily: 'IBM Plex Sans, system-ui, sans-serif'
    fontSize: '14px'
    fontWeight: 400
    lineHeight: 1.65
  label:
    fontFamily: 'IBM Plex Sans, system-ui, sans-serif'
    fontSize: '12px'
    fontWeight: 500
    lineHeight: 1.4
rounded:
  sm: '4px'
  md: '6px'
  lg: '8px'
  xl: '12px'
spacing:
  xs: '4px'
  sm: '8px'
  md: '12px'
  lg: '16px'
  xl: '24px'
components:
  button-secondary:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.text-secondary}'
    rounded: '{rounded.xl}'
    padding: '6px 12px'
  field:
    backgroundColor: '{colors.canvas}'
    textColor: '{colors.text-primary}'
    rounded: '{rounded.xl}'
    padding: '10px 12px'
---

# Design System: Mezair

## Overview

**Creative North Star: "The Quiet Workbench"**

Mezair is a dark desktop product used for sustained technical work. Its interface uses restrained colour, compact controls, and clear tonal layers so the user's repository, conversation, and current operation remain obvious. Density is earned by utility; detail that is not needed now is progressively disclosed.

The system rejects dashboard clutter, nested-card sprawl, decorative status chrome, decorative glass, neon terminal cosplay, and motion without purpose.

**Key Characteristics:**

- A monochrome horse-M identity, with may-ZAIR on introductory lockups.
- Dark, tinted canvas with two clear surface layers.
- IBM Plex Sans for interface copy and IBM Plex Mono for code and commands.
- Orange reserved for selection and primary action; semantic colours communicate state.
- Flat by default, with borders and tonal shifts doing most depth work.

## Colors

The default Mezair palette is cool navy with a restrained orange action accent. The horse-M identity is monochrome; the action accent belongs to the active theme and is not forced over theme selection, focus, or semantic colours. Theme variants may replace token values, but their semantic roles stay fixed.

### Primary

- **Action Orange** (`#ff8a3d`): current selection, primary action, and important focus cues.

### Neutral

- **Night Canvas** (`#0b1020`): application and conversation background.
- **Workbench Surface** (`#111827`): rails, toolbars, and secondary panes.
- **Raised Surface** (`#172033`): hover, selected-neutral, and nested control states.
- **Structural Border** (`#33415f`): structural separators and control outlines.
- **Primary Ink** (`#f8fbff`), **Secondary Ink** (`#cbd6e6`), **Muted Ink** (`#95a3b8`): information hierarchy.

### Named Rules

**The One Accent Rule.** The active theme's accent marks selection or action, never decoration.

### Theme variants and custom palettes

The app retains its Dark, Light, Prompt Whisperer, Merge Conflict, Token Bender, and Agent After Hours themes. **Code Dark** adds a neutral graphite canvas (`#121314`, `#191a1b`) with a cool blue action accent (`#48a0c7`). `System` follows the operating system's light or dark appearance.

Custom themes use a fixed color-token allowlist for surfaces, borders, text, accents, semantic states, personas, syntax, and terminal colors. A saved palette resolves every token; omitted imported colors use the matching light or dark defaults. Values must be hex colors (`#rgb`, `#rgba`, `#rrggbb`, or `#rrggbbaa`). The main canvas and terminal background stay opaque. Body, syntax, and terminal text must meet 4.5:1 contrast; the active accent must meet that ratio against each app surface and its foreground against the accent. Low-contrast imports stay editable as drafts with warnings until repaired; saving a theme requires passing the checks.

Import accepts standalone VS Code JSON and JSONC data. It maps supported workbench colors, TextMate scopes, and terminal ANSI colors. Includes, malformed JSONC, unsafe mapped colors, and unsupported mapped color values are rejected; imports never read referenced files or install extensions. Custom palette definitions stay local to the device. If a selected custom ID has no local definition, the app displays Dark and reports the missing palette; deleting the active local palette saves Dark as the selection. Theme application drives renderer tokens, Shiki highlighting, and live xterm colors from the same resolved palette.

The default appearance view loads the theme selector and saved library. Import, editing, and design tools load when opened. The designer recommends an available general-purpose model from connected, enabled providers, with provider and model choices scoped to the current design. Refreshing choices preserves the draft and conversation; these choices do not change chat preferences.

## Typography

**Display Font:** IBM Plex Sans (system-ui fallback)

**Body Font:** IBM Plex Sans (system-ui fallback)

**Label/Mono Font:** IBM Plex Mono (ui-monospace fallback)

**Character:** Technical and readable, with weight and colour carrying hierarchy instead of oversized headings.

### Hierarchy

- **Title** (600, 14px, 1.4): panel names and important row titles.
- **Body** (400, 14px, 1.65): conversation prose, descriptions, and longer status copy; cap prose near 72ch.
- **Label** (500, 12px, 1.4): metadata, compact controls, and timestamps.
- **Mono** (400-500, 12-14px): commands, paths, identifiers, and code only.

### Named Rules

**The Conversation Rule.** Assistant prose is the strongest continuous reading surface; tool metadata must not fracture it.

**The Brand Lockup Rule.** The startup wordmark uses 44px as an intentional brand exception; it does not expand the normal interface type scale.

## Elevation

Mezair is flat by default. Tonal layering and one-pixel borders establish structure; shadows are reserved for floating menus, overlays, and hover feedback that genuinely changes layer.

### Named Rules

**The Structural Depth Rule.** Do not add a shadow where a surface token or divider already explains the hierarchy.

## Components

### Brand identity and startup lockup

The approved horse-M silhouette is the product identity. Reuse the canonical vector in `../branding/mezair-mark.svg`; the renderer copy is `src/renderer/assets/mezair-mark.svg`. Preserve all three paths and the source proportions. The renderer uses a mask in the surrounding text colour, so the mark is dark on light surfaces and light on dark surfaces. Keep the identity monochrome; action orange retains its existing functional role.

The introductory lockup combines the mark, a lowercase **mezair** wordmark, and **may-ZAIR** below it. The pronunciation belongs on the startup introduction and other introductory brand treatments, not every sidebar label. The sidebar keeps its compact mark and ordinary interface text.

The desktop startup surface uses the following component-specific values:

- The mark occupies a 176px square mask box and keeps the vector's proportions within it.
- The wordmark uses IBM Plex Sans at 44px, weight 700, line height 1, and tracking −0.03em. This is the intentional startup wordmark exception, not a new panel-heading size.
- The pronunciation uses IBM Plex Mono at 12px with tracking 0.08em and the secondary text colour. The wordmark and pronunciation have a 12px gap.
- A plain 12px status message states the current startup state. The enclosing surface is a polite live status region.
- The indeterminate progress track is a 2px hairline, at most 220px wide and otherwise 62vw, with fully rounded ends. Its 999px radius is an intentional exception for a thin progress line, not a container or control radius token. The monochrome moving segment occupies 40% of the track and inherits its rounded ends; the track uses the subtle border colour. It conveys activity, not a percentage or completion estimate, and is hidden from assistive technology because the status text owns the meaning.

The lockup rises 10px and fades into place once over 600ms with `cubic-bezier(0.16, 1, 0.3, 1)`. While startup is active, the progress segment moves horizontally in a restrained 1.3-second ease-in-out loop. Do not add rotation, bounce, colour cycling, or extra animated decoration to the mark. Under `prefers-reduced-motion: reduce`, both animations stop; the mark, name, pronunciation, status, and a static progress segment remain visible.

Video introductions may scale this same mark and wordmark to their composition. Native companion launch screens may use the static mark. The desktop startup sizes do not redefine mobile, video, or ordinary interface typography.

### Buttons

- **Shape:** compact rounded rectangle using 8-12px radii.
- **Primary:** accent colour is rare and reserved for the primary action in the current context.
- **Hover / Focus:** tonal shift on hover; two-pixel accent focus ring with an offset.
- **Secondary / Ghost:** border or tonal background, with clear text hierarchy and no decorative shadow.

### Chips

- **Style:** compact semantic label with tinted background and matching text.
- **State:** combine colour with text or icon; never make colour the only signal.

### Cards / Containers

- **Corner Style:** 8-12px where containment is necessary.
- **Background:** canvas and workbench surface tokens.
- **Shadow Strategy:** flat at rest.
- **Border:** one-pixel structural border.
- **Internal Padding:** 12-16px, varied by content density.

### Inputs / Fields

- **Style:** canvas background, structural border, 12px radius.
- **Focus:** visible accent ring and border shift.
- **Error / Disabled:** semantic colour plus plain-language state; preserve entered content.

### Chat Composer

The chat composer is a focused surface-level exception to the general field shape. Its shell uses a tinted tertiary background with one lit edge, subtle depth and a solid fallback for reduced transparency or forced colours and a 24px radius, concentric with its 32px controls and 10px footer inset; the message editor is 16px with a 26px line height, starts at 76px, grows with available width, and scrolls after reaching 200px. Give the text 18px top and 20px side insets. Focus outlines the whole shell. Keep transcripts, decisions and code opaque. The command palette can use the same material.

Every footer control shares one recipe: 32px tall, fully rounded, ghost until hover (`bg-hover`, never `bg-tertiary`, which is the shell colour), 12px medium labels, 14px icons at a 1.75 stroke and 12px tertiary chevrons. The left group is attach (Plus), thread access and chat setup. Access collapses to a shield icon at the default level and names itself (warning tone when elevated, error tone on a selection error) whenever it differs. The right group is one model chip, voice and send. The model chip shows the provider in tertiary, the model, and a tertiary detail naming only what differs from a default build run (`Plan`, reasoning effort, `Fast`); its panel holds the model list and the run settings (Mode, Reasoning, Subagents, Fast mode). While a run is busy the model is locked with its reason shown, and the run settings stay editable. A standalone run-settings chip appears only when the model cannot be changed here. Send is a 32px split control: the primary (ArrowUp, or the labelled Guide, Queue or Side choice) and its mode menu share one fill, neutral when there is nothing to send and accent when ready; selecting a mode does not submit the draft. Stop is a 32px ghost circle. The Enter hint below the composer appears only while a run is busy, when Enter guides, queues or asks a side question. The busy preference sets the initial action and an explicit choice takes precedence, except in newline mode. Below 600px the footer groups size to their content and wrap only when they do not fit, run settings drop their label, and the provider prefix is hidden while staying in the control's accessible name.

The model panel opens in **Simple** view: a short list of saved models using their actual model names, with provider and reasoning to distinguish choices. Choosing one applies its provider, model and reasoning together and closes the picker. Settings offers a **Models / Slider** choice for Simple; the slider moves between configured points without exposing individual run controls. Aliases belong only to slider point labels. A persistent **Simple / Advanced** switch stays at the top of both views. Advanced exposes the full model browser, agent rail, run settings and preset configuration; the view choice is remembered locally. Switching views never changes the selected model or run settings. While a run is busy, the panel shows the locked model and editable run settings directly, retaining the idle view preference for afterward. Saved choices and slider labels are configured in Settings.

#### Save model

Settings and preference forms **autosave** — changes persist on change/blur
with a quiet tick/spinner indicator ("Saved", "Saving…") rather than a page-level
Save button. The exception is credential/secret forms, which use an explicit
Save action so secrets are only transmitted deliberately. Do not add "Save"
buttons to ordinary settings panels; do not autosave raw secrets on keystroke.

### Navigation

Use familiar desktop rails and toolbars. Active workspace, route, and thread must remain unambiguous. Collapse lower-priority actions before shrinking labels into ambiguity.

### Preview toolbar

Preview uses two compact rows. The first holds the Web/Simulator switch, a note toggle and window actions. Web navigation and the address field share the second row; Simulator shows its state, reload and start/stop controls. Agent connection setup and technical connection details live in menus. The note field opens only when requested. Keep controls usable at 320px pane width.

### Factory Line

Software factories draw every issue run on one eight-station rail: Intake, Build, Verify, PR, Checks, Merge, Confirm, Done (`components/factories/factory-line.ts`, `styles/factory-line.css`). The same rail appears as the factory's station board (live load per station, a filter toggle), a run's journey (passed track solid, ahead faint, notes such as repairs, PR number and check counts), an eight-segment track in list rows, and vertically in the definition editor, where each section configures the station it is named after. Blocked and paused runs keep the station where they stopped.

State vocabulary is fixed and always pairs colour with an icon or word: live work carries the turn card's accent heat and breathing glyph; waiting on GitHub is info; a person's approval is warning ("Needs you"); blocked is error; done is success; paused, cancelled and picked-up runs are neutral. Budgets are a value plus a hairline meter, never a ring. The run list groups Needs you, In progress and Finished, and supports arrow keys, j/k, Home and End. Granting standing authority (save and activation) uses the authority sheet: plain-language rows for what the revision may do, the exact policy text and definition behind disclosures, and the review fingerprint beside the confirming action.

### Activity Group

Agent commands, file edits, reads, approvals, plans, and goals form progressively disclosed activity groups between conversation content. Keep answers, inline results, question receipts and subsequent activity in first-appearance order as text streams. Pending sends retain their place without becoming the owner of the executing turn's output. Completed activity is one quiet disclosure row with the turn outcome, action count and measured duration. Current work, approvals and failed turns retain their visible detail. A completed turn is not labelled failed because an earlier command exited nonzero; expanded activity and command history preserve every failed operation and its output. Unknown and stopped outcomes still expose failures. The command-evidence footer uses one collapsed history row for completed turns that contain failures; it does not repeat the file list and full run summary.

### Review in the thread

Lead with the verdict and grouped actionable findings. Each inline row shows selection, title and file/line; the group supplies severity once, and an open finding needs no repeated status badge. Opening a finding enters the existing workbench with individual actions, rationale, diffs and comments. Fix selected remains an explicit action. Review details is collapsed by default and retains stats, risks, chapter summaries, file diffs, notes, acceptance, work-item creation and PR publication. Keep the default action row compact, with Review details and Open review together. No-findings and streaming states remain explicit; read-only action boundaries are unchanged.

The expanded review fills its chat stage without a second padded scroll frame. Layout follows the workbench's available width: show the chapter/file rail from 1120px, replace it with a grouped file picker below that, and use Code / Findings controls below 700px so each pane stays readable. Opening a specific finding starts on its detail in compact panes. Diff callouts show the finding title and severity; rationale and individual actions live in the detail pane. The findings list keeps selection, severity icons and readable titles, with bulk actions appearing in the footer only when findings are selected. Comments and detached windows retain their existing entry points.

## Do's and Don'ts

### Do:

- **Do** keep workspace-scoped state correct before rendering it.
- **Do** keep assistant prose near 72ch and visually quieter than user prompts without wrapping every fragment in a card.
- **Do** group operational events by turn and reveal command details on demand.
- **Do** retain visible keyboard focus, reduced-motion support, and non-colour status labels.
- **Do** reuse the approved monochrome horse-M and reserve may-ZAIR for introductory lockups.

### Don't:

- **Don't** use dashboard clutter, nested-card sprawl, or decorative status chrome.
- **Don't** allow hidden workspace boundaries or stale cross-workspace content.
- **Don't** fragment chat transcripts with tool calls or streaming implementation details.
- **Don't** stack translucent surfaces or use decorative glass, neon terminal cosplay, gradient text, or coloured side-stripe cards.
- **Don't** animate layout properties or add motion without a state-change purpose.
- **Don't** apply the 44px startup wordmark or fully rounded progress-line radius to ordinary interface elements.
