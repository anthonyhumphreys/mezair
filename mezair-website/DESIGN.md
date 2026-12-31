---
name: "Mezair website"
description: "Orange marketing pages with real Desktop captures, and warm light or dark reading pages under the same masthead."
colors:
  reading-light-ground: "oklch(0.985 0.006 65)"
  reading-light-text: "oklch(0.18 0.02 57)"
  reading-light-card: "oklch(0.996 0.003 65)"
  reading-light-muted: "oklch(0.46 0.025 57)"
  reading-light-rule: "oklch(0.89 0.014 60)"
  reading-light-primary: "oklch(0.75 0.17 54)"
  reading-light-action-ink: "oklch(0.16 0.02 57)"
  reading-light-accent: "oklch(0.64 0.18 48)"
  reading-dark-ground: "oklch(0.16 0.02 57)"
  reading-dark-text: "oklch(0.976 0.009 65)"
  reading-dark-card: "oklch(0.2 0.02 57)"
  reading-dark-muted: "oklch(0.745 0.018 60)"
  reading-dark-rule: "oklch(0.315 0.022 57)"
  reading-dark-action: "oklch(0.75 0.17 54)"
  reading-artifact-light: "oklch(0.17 0.03 265)"
  reading-artifact-dark: "oklch(0.13 0.025 265)"
  cine-ground: "oklch(0.16 0.02 57)"
  cine-text: "oklch(0.976 0.009 65)"
  cine-muted: "oklch(0.745 0.018 60)"
  cine-rule: "oklch(0.315 0.022 57)"
  cine-action: "oklch(0.75 0.17 54)"
  cine-action-ink: "oklch(0.16 0.02 57)"
  cine-window: "oklch(0.168 0.033 266)"
  cine-raised: "oklch(0.212 0.035 263)"
  cine-scene-text: "oklch(0.96 0.008 255)"
  cine-scene-dim: "oklch(0.76 0.024 255)"
  cine-scene-accent: "oklch(0.77 0.17 53)"
  cine-ok: "oklch(0.8 0.15 158)"
  cine-warn: "oklch(0.86 0.13 86)"
  cine-del: "oklch(0.73 0.15 22)"
typography:
  display:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "clamp(2.85rem, 8.7vw, 8.5rem)"
    fontWeight: 800
    lineHeight: 0.94
    letterSpacing: "-0.022em"
  headline:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "clamp(2.6rem, 6.6vw, 6rem)"
    fontWeight: 800
    lineHeight: 0.94
    letterSpacing: "-0.022em"
  reading-display:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "clamp(2.4rem, 1.6rem + 3vw, 4rem)"
    fontWeight: 800
    lineHeight: 0.98
    letterSpacing: "-0.022em"
  body:
    fontFamily: "Archivo, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.0625rem"
    lineHeight: 1.65
    fontVariation: "\"wdth\" 100"
  doc-body:
    fontFamily: "Archivo, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.0625rem"
    lineHeight: 1.75
  lede:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "clamp(1.25rem, 1.9vw, 1.65rem)"
    fontWeight: 450
    lineHeight: 1.32
  label:
    fontFamily: "Archivo, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.3
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "0.8125rem"
    lineHeight: 1.75
rounded:
  control: "calc(0.625rem - 2px)"
  artifact: "0.625rem"
  panel: "0.75rem"
  window: "16px"
  pill: "999px"
spacing:
  shell-x: "1.25rem"
  shell-x-wide: "2rem"
  action-gap: "0.75rem"
  scene-gap: "1rem"
  content-gap: "1.5rem"
  title-column-gap: "3rem"
components:
  button-primary:
    backgroundColor: "{colors.reading-light-primary}"
    textColor: "{colors.reading-light-action-ink}"
    rounded: "{rounded.control}"
    padding: "0.5rem 1rem"
    height: "2.5rem"
  button-primary-marketing:
    backgroundColor: "{colors.cine-action}"
    textColor: "{colors.cine-action-ink}"
    rounded: "0.6rem"
    padding: "0 1.4rem"
    height: "3.1rem"
  button-outline:
    backgroundColor: "{colors.reading-light-ground}"
    textColor: "{colors.reading-light-text}"
    rounded: "{rounded.control}"
    padding: "0.5rem 1rem"
    height: "2.5rem"
  button-ghost:
    textColor: "{colors.reading-light-muted}"
    rounded: "{rounded.control}"
    padding: "0.5rem 1rem"
    height: "2.5rem"
  search-field:
    textColor: "{colors.reading-light-text}"
    height: "3.5rem"
  branch-chip:
    textColor: "{colors.cine-scene-dim}"
    rounded: "{rounded.pill}"
    padding: "0.1rem 0.55rem"
  scene-turn-card:
    backgroundColor: "color-mix(in oklch, oklch(0.212 0.035 263) 55%, oklch(0.168 0.033 266))"
    textColor: "{colors.cine-scene-text}"
    rounded: "{rounded.panel}"
    padding: "0.65rem 0.8rem"
  scene-window:
    backgroundColor: "{colors.cine-window}"
    textColor: "{colors.cine-scene-text}"
    rounded: "{rounded.window}"
  reel-tab:
    textColor: "{colors.cine-muted}"
    padding: "0.65rem 0.25rem 0.35rem 0"
  navigation-link:
    textColor: "{colors.reading-light-muted}"
    rounded: "{rounded.control}"
    padding: "0 0.75rem"
---

# Design System: Mezair website

## Overview

Mezair Desktop is the free, open-source app at the centre of the site. The marketing pages show how one developer can use their existing agents across machines. Real product captures demonstrate what runs today. The shared waitlist covers hosted Sync & Mesh and Cloud Agents. Only selected beta testers get Cloud Agents access.

The orange and warm black palette covers `/`, `/sync`, `/pricing`, `/products/compliance`, `/what-does-mezair-mean` and `/privacy`. Docs, account and shared artifacts use the same orange masthead, black footer, Bricolage headings and warm neutrals around a light or dark reading area. The Compliance dashboard matches them with its own top bar. The browser workspace keeps the Desktop palette.

## Colors and typography

`app/marketing.css` scopes the palette to `.cine` (whole marketing pages), `.chrome` (the masthead, title band and footer around reading pages) and the initial analytics choice. Use the full orange field for the masthead, headline and major changes in the story. Invert the waitlist button on orange. Reserve the navy of the Desktop UI for captures and the Mesh diagram. Keep the horse-M monochrome and preserve its geometry.

`app/layout.tsx` loads Bricolage Grotesque with optical sizing as `--font-display`; `.font-display` applies it on reading pages. Set the homepage title in three lines at 800 weight, 0.9 line height and -0.022em tracking. It scales with the hero unit (`--u`), up to about 205px on wide displays. Keep the secondary pages a step smaller. Docs use Archivo for reading text and Bricolage for headings, with a rule above each second-level heading. JetBrains Mono carries commands, paths and operational detail.

## Layout and controls

Keep marketing content within 82rem with at least 1.25rem gutters. The homepage hero and feature scene scale together to 91.1 `--u` (1640px at most). Let the slanted wall cross from orange into black. Use soft shadows on product images and simple rules between prices. The menu collapses at 950px. At 800px and below, stack comparisons and place the sticky feature preview above the controls. Switch to the narrow thread at 560px.

`components/site/header.tsx` is the only masthead. Pass `reading` on docs, account and shared items to offer the download and theme toggle in place of the waitlist.

Keep “Join the waitlist” prominent on marketing pages. Use a normal link to `/waitlist` so the signup redirect only runs on a visitor’s request. The secondary download goes to the cross-platform releases page. Keep the direct Mac build and self-host guide accessible in the footer. The first analytics choice stays in flow. The preferences button reopens it on demand.

## Components

### Search field and documentation

Documentation search is a 56px-tall, transparent field within a ruled dialog header, with muted placeholder text and an accent search icon. Its wrapper, result selection and close control provide the interaction structure; the bare input does not acquire an invented standalone border. Search opens with `/` or Command/Ctrl-K. Documentation code blocks use bounded dark artifact panels with copy controls; notes, tips and warnings use labeled tinted callouts.

The documentation landing page opens with an orange title band holding search, then ruled task links and a product list. Do not add a second expandable index of every page. All product status labels currently read Beta.

Setup prompts use a `prompt` fence with an Agent prompt label and a Copy prompt button. Their text wraps in the body font, including on mobile. Copy feedback restores the original action label. Public docs describe user tasks and practical limits; internal test reports, acceptance plans and launch checklists stay in repository docs and runbooks.

### Real captures

Every product image is the production Mezair Desktop UI rendered with synthetic fixture content (the Acme workspace, Dana's devices, example jobs). `scripts/capture-screens.mjs` captures the Electron shell, the `mezair-app` replay harness and the production ChatView probe over the DevTools protocol, writes 2× WebP to `public/screens/` and records each capture's source, fixture, size and app commit in `manifest.json`. `appWorkingTree: true` marks a capture taken from uncommitted app source on top of that commit. Where a whole window would be too small to read, the script cuts a derived focal crop from the shipped capture: a plain rectangle, never retouched or recomposed, recorded with `source: "crop"`, `cropOf`, its pixel `box`, and the source's commit and capture date. `lib/screens.ts` pairs every capture with alt text that describes the screen in words and a short caption. Never draw product UI in the website; add a replay fixture instead. Docs reference captures with `![alt](/screens/id.webp "caption")`, which renders a sized, lazy `.doc-figure`.

### Homepage wall

A wall of named captures leans 12° beside the title and runs on past the orange. Wide screens show three columns; phones show two under the buttons, off both edges. Keep software factories, Sync & Mesh and the iPhone companion in the first visible positions. Names sit inside the dark cards so they read on both grounds. Start every column on a whole card below the header: a straight crop there fights the slant, and a glass header turns the dark cards muddy. The columns slide past each other on scroll. The wall is illustrative: names are text, images have empty alt text, and the feature scene describes the same captures in full.

### Feature scene

Four headline features share one pinned stage: software factories, Sync & Mesh, iPhone companion and code review. Each capture rises along the wall's slant, settles upright, eases towards its focal point and leaves the same way. Scroll drives everything; nothing autoplays. `scroll-scene.tsx` writes progress as custom properties and CSS owns layout and transforms. Portrait screens put the copy above the capture and use a readable crop. Without motion, scripting or 520px of height, the features are ordinary stacked sections. Focusing an off-stage link scrolls its feature on. Keep the list to four; everything else belongs in the switcher below.

### Feature switcher

Use hover, keyboard focus and tap to update the same selected state. Expose the selected control and the corresponding image to assistive technology. Keep the preview height stable and avoid autoplay. Link the additional features to their guides.

### Mesh stage

One SVG stage, four stories: Sync (an edit is sealed, relayed as ciphertext and opened on two devices), Mesh job (pinned commit, durable record, lease, live stream back, credentials staying on the worker), LAN-first routes (LAN probed first, fallback to the next route that answers, the returning route authenticating and catching up before the switch) and Handoff (the seven real `HandoffState` values, a sealed checkpoint and the generation moving 4 → 5). Devices, commits and output are fixture content; order, states and limits follow `cloud/contract`. A `requestAnimationFrame` clock advances only on screen, in a visible tab and without reduced motion; chapter choice plays once and holds; reduced motion and the server render show each chapter's key frame. Each chapter has a text summary for assistive tech, a caption with the current beat in words, and an ordered beat list. Orange marks live movement, green completion, yellow attention and red failure, always with words.

### Animated mark

`<AnimatedMark>` paints the canonical horse-M in the manner of sumi-e, left to right. A dry-brush ground line draws first. One continuous brush gesture follows: up from the tail's tip, over into the valley, up the neck and a firm stop at the muzzle. The foreleg is laid as that brush passes the shoulder, with a flick of ink at the hoof. Bristles run ahead of the body of ink for dry-brush streaks, a turbulence filter gives the edges paper fibre, ink pools where the brush lands, and a blurred wet bleed dries into the crisp mark. A settle layer then seals the exact geometry. The horse then makes one collected rise as a single rigid body, pivoting on the tail's tip, while only the separate foreleg folds. It lands slightly forward on a sampled spring. The whole entrance takes about 3.6s and is monochrome. Every keyframe fills backwards only, so the resting mark is the base style for no-JS, reduced motion and the end state. Pressing it replays. On the homepage it sits in the close, where `MarkOnView` remounts it to replay the entrance the first time it is 60% in view; before that, and without JavaScript, the settled mark is already shown. Any mark inside `.mk-hover` (header, footer and the painted mark itself) tilts up 3.5° as one body, with the foreleg folding 10°, on hover or focus. Never alter the geometry or move its shapes independently, except the foreleg about its shoulder. Brush centrelines live in `mark-geometry.ts`.

### Social cards

Marketing cards use orange and black. Documentation cards retain a dark background. Use the static Archivo and JetBrains Mono files in `app/_og/fonts` for Satori compatibility.

### Plans and availability

Show each plan once with expandable details. Distinguish planned hosted pricing from available purchases. State that self-hosting carries infrastructure costs. Cloud Agents is in development with pricing and availability to be confirmed. Avoid promising access to everyone on the waitlist.

### Naming and horseplay

`/what-does-mezair-mean` gives the name a visual expression of controlled power. The large horse-M sits above a hairline ground. “A little horseplay” triggers a single 1.2s collected hop; there is no entrance autoplay. The caption changes through a polite live region. Reduced motion removes the hop and button transition while preserving the action and text feedback.
