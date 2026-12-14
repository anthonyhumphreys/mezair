# BLACKOUT

An original 102.4-second Mezair film. A fictional concert has 16,384 individually addressed lights. When the lighting controller fails over, a delayed blackout from the former controller undoes the new controller's live cue. The two matching lamp shots show the same two arrivals with different results.

## Production

Use the video workspace with Node 22.6+, FFmpeg with libx264 and ffprobe. The render uses the same WebGL rig, drum synthesis, and ordered frame pipeline as the earlier Mezair films.

- `npm run render:blackout` regenerates the replay fixture, synthesizes the 48 kHz stereo score, and renders the 3840 × 2160 master at 60 fps.
- `npm run proof:blackout` renders half-bar stills to `out/blackout-proof`. An optional pair of frame numbers selects a range. Generate the score first.
- `npm run test:blackout` checks the replay, event timing, musical rests and PCM output.
- `npm run studio` opens Remotion. Choose Blackout.

The master is `out/Mezair-Blackout.mp4`. The composition starts at `src/blackout/Film.tsx`. The camera, stage shaders, UI, metaphorical light fixture and agent visualizations are each driven by the frame clock. Assets are local.

## Cue sheet

At 150 BPM one quarter note is 24 frames and a sixteenth is 6 frames. Timings below start at zero.

- **00:00.0** The camera pulls up from the stage. Every light goes dark at 00:04.8 and the mix falls silent for a full bar.
- **00:06.4** Alex opens the incident in Mezair. The architecture view follows the path from controller to receiver. Two signals cross the screen.
- **00:16.0** An encrypted Mesh connection brings Alex's desktop thread onto mobile. The send lands a sixteenth before the replay.
- **00:28.8** Alex publishes a snapshot. Maya picks it up in a private workspace on a different machine.
- **00:35.2** A Mezair Cloud agent replays the failure. A separate Codex Cloud task traces the sequence reset. The two pitched parts take opposite sides of the stereo field.
- **00:44.8** Generation takes precedence over sequence. The fixture stays lit on the second replay.
- **00:54.4** Theo's Council gets three notes for three independent perspectives. One asks about restart. A quarter of the arena goes dark.
- **01:05.6** Check the sender and save the accepted cue before rendering it. The simulated recovery now preserves every light.
- **01:13.6** Full Stop, factory checks and review. The drums withdraw while the PR stays open. Maya chooses to merge in GitHub.
- **01:29.6** The initial blackout returns over the full hook. This time all lights stay on.
- **01:39.2** Mezair.

## Evidence and artistic scope

The local replay in `scripts/blackout-replay.mjs` is deterministic. It models two trusted controller generations, delayed and duplicated packets, an untrusted packet and a reboot on every fourth receiver. It compares arrival order, a bare counter, an in-memory generation and sequence, and saved receiver state. Trust and durable storage are modeled with a flag and an in-memory snapshot. This demonstrates ordering under the specified replay, with no benchmark or real-world reliability claim.

Aurora, its issue, the people, task results, reviews, PR and rehearsal are fictional. The app screens are animated reconstructions. Council and Full Stop are conceptual skill presentations. The former shows three independent reviewers and a recovery concern. The latter stops at a merge-ready PR with auto-merge off. The subsequent merge is an explicit human action. No provider was contacted or deployment started to make the film.
