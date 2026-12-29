---
title: Build and release
navTitle: Build and release
description: Develop, test, package and release Mezair Desktop on macOS, Windows and Linux.
product: Mezair Desktop
section: Guides
journey: build
order: 230
---

# Build and release

Mezair Desktop is an Electron app with native dependencies, so building and releasing it takes a little more care than a website.

## Local development

From `mezair-app/`, prepare the local Cloud and Registry CLI bundles before installing Desktop dependencies:

```bash
node ../.github/scripts/prepare-desktop-clis.mjs
pnpm install
```

Start the Electron app:

```bash
pnpm dev
```

Run common checks:

```bash
pnpm test
pnpm lint
pnpm build
```

Native modules such as `better-sqlite3` and `node-pty` may require rebuilds after Node, Electron, or platform changes.

## Workspace packages

| Path | Purpose |
| --- | --- |
| `src` | Main Electron runtime, preload bridge, shared contracts, and renderer app. |
| `mobile` | Expo companion app. |
| `raycast/mezair` | Raycast extension for local control. |
| `video` | Remotion video project. |
| `prompts` | Prompt templates used by LLM workflows. |
| `resources` | App icons and helper resources. |
| `scripts` | Build, packaging, signing, notarization, and external-control scripts. |

## Distribution

Production packaging uses `electron-builder`. The repo includes scripts for internal unsigned builds and signed/notarized macOS builds.

Typical release concerns:

- native module rebuilds
- app identity and branding
- app icons and packaged resources
- macOS signing and notarization secrets
- Windows and Linux packaging targets
- update and distribution strategy
- release notes and verification evidence

Unsigned internal builds and signed, notarised builds are different release paths. A DMG that opens on your machine isn't proof a release works.

## Tag-triggered packages

Bump the desktop version in `mezair-app/package.json`, commit it, and push a matching `app-v<version>` tag to run the platform release workflows:

| Target | Build command | Published artifacts |
| --- | --- | --- |
| macOS Apple Silicon | `pnpm run dist:mac:arm64:mezair:notarized` | Versioned DMG, stable `Mezair-latest-arm64.dmg`, ZIP, and SHA-256 manifest |
| Windows x64 | `pnpm run dist:win:x64` | NSIS installer and portable executable, with checksums |
| Linux x64 | `pnpm run dist:linux:x64` | AppImage, deb, and pacman packages, with checksums |

Tag builds require a Mezair Ltd Developer ID signature, Apple notarization, a stapled ticket and a successful Gatekeeper assessment before publishing macOS assets. A failed macOS job can leave a release with only Windows and Linux downloads.

Production builds can include a pinned public key and HTTPS origin for [automatic updates](/docs/desktop/installation#updating-desktop). Each platform publishes its signed feed after verifying the public download against the release artifact. Local development and candidate previews skip update checks.

Manual dispatch builds the selected commit. Leave `verify_only` enabled to test signing and notarization without creating tags or uploading assets. For publication, the requested tag must match `mezair-app/package.json` and identify the exact build commit. The workflow creates a missing tag at that commit and checks its remote target again before publishing.

The signed path can also build locally on Apple silicon with Xcode tools and the required credentials:

```bash
pnpm run dist:mac:arm64:mezair:notarized
```

The local script accepts `CSC_LINK` plus `CSC_KEY_PASSWORD`, or an installed identity named by `CSC_NAME`. It supports `APPLE_API_KEY_BASE64` with its key id and issuer, an Apple ID with app-specific password and team id, or a stored `APPLE_KEYCHAIN_PROFILE`. The GitHub workflow uses `CSC_LINK` and `CSC_KEY_PASSWORD` plus either the API-key secrets or Apple ID secrets in the `mezair-production` environment. It does not use a preinstalled keychain profile. The script validates the app signature, Gatekeeper result, stapled ticket and installer archive integrity. Never paste credential values into logs or release notes.

Platform workflows upload to the same GitHub release and can finish at different times. Check all three jobs and the uploaded assets before declaring the release complete. Packaging success does not establish runtime feature parity across operating systems; the current browser change-review runner, for example, depends on POSIX process checks.

## Mobile companion checks

Companion app work is scoped under `mobile`.

Common commands:

```bash
pnpm --dir mobile start
pnpm --dir mobile ios
pnpm --dir mobile android
pnpm --dir mobile typecheck
pnpm --dir mobile lint
```

Companion features should be tested against the desktop pairing and approval surfaces they control.

## Release evidence

For a release candidate, keep:

- commit or tag
- build command
- platform target
- signing/notarization status
- smoke test result
- critical workflow checks
- known limitations
- rollback or rebuild notes

Release notes should say what changed and how it was checked. Keep them plain.
