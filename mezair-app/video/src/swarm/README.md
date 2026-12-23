# Mezair — Swarm

The 4:5 feed version uses its own device choreography and node positions. The 16:9 edit uses the same 480 frames of musical time. The CTA stays visible from 6.0 s to the last frame.

## Render

From the standalone video project with its npm dependencies, Node 22.6+, Python 3 with NumPy and SciPy, FFmpeg with libx264 and AAC, and ffprobe on PATH, run `npm run render:swarm`. The original render used macOS, Helvetica Neue, Menlo and Chrome Headless Shell with ANGLE. Run `npm run score:swarm` before previewing **SwarmFeed** or **Swarm** in Remotion Studio.

- `out/Mezair-Swarm-Feed.mp4` is the 1080 × 1350 feed cut.
- `out/Mezair-Swarm.mp4` is the 3840 × 2160 master.
- `out/Mezair-Swarm-1080p.mp4` is the smaller widescreen copy.
- `out/Mezair-Swarm.m4a` is the standalone score.

The score uses the original Brace synthesizers with a new percussion pattern, break, send and reply tones, and final chord timing. The Swarm mix adds a centred sub, a separate stereo mid-bass layer and a sixteenth-note break before the team handoff. The test checks the stereo mix and seven destination positions. The finishing script checks timestamps and stream durations after encoding.

## What is depicted

The UI, Acme workspace, tasks and Linux response are animated examples. No remote job ran for the film. The opening illustrates synced workspace configuration, workflows, custom agents and selected settings. The orange connections represent provider sessions accessible in Mezair. They do not use the encrypted device-to-device Mesh transport. The blue connections represent the local Mac, remote Linux host and Mezair-managed compute. Mezair Cloud Agents are a preview and require hosted compute access. Maya shares a snapshot of Checkout tests. Pickup imports the context into a new private chat after review. The edit skips the download and import steps. The phone shot compresses a follow-up to an existing host thread and a subsequent remote test run.

Product references in the sibling website workspace are `content/docs/desktop/sync-and-mesh.md`, `provider-cloud-sessions.md` `companion-surfaces.md` and `../sync/artifacts-and-shares.md`.
