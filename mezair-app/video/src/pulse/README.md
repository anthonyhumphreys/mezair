# Mezair Pulse

Five short films follow a fictional music app through software delivery. Each one is a standalone 3840 × 2160, 60 fps composition. The instruments, desktop, mobile, names, review findings, test results and pull requests are animated examples. Rendering never contacts a provider or changes a repository on GitHub.

## The five cuts

1. **Drift** at 180 BPM. A second click moves 100 ms ahead. When the clock uses absolute beat times, both clicks land together. The film compresses the 300-beat experiment into the introduction.
2. **Loop** at 150 BPM. A one-tap requirement becomes a four-bar recording. The transport records for exactly sixteen beats and the bass phrase repeats under playback.
3. **Private** at 150 BPM. A code review catches a stale badge. A security review finds that a revoked link still plays audio. The lead drops to a single note as the team patches the read and tests revocation.
4. **Split** at 180 BPM. Pads and keys take opposite stereo positions. Alex and Maya share a thread snapshot, then combine the prototypes in a new sketch.
5. **Assembly** at 180 BPM. A software factory takes a 24-bit WAV export through the eight stations. The team repairs a failed round-trip test and a human approves the merge. Percussion and pitched parts build up as the run advances.

## Working in the video project

Use Node 22.6 or newer and FFmpeg with libx264 and ffprobe. Run commands from `mezair-app/video`.

- `npm run studio` opens Remotion with the generated tracks.
- `npm run test:pulse` synthesizes the five tracks and checks the cue sheet, phase correction arithmetic, loop, sample counts and drops.
- `npm run proof:pulse` saves quarter-scale stills every two beats in `out/proof-*`. Generate the scores first.
- `npm run render:pulse` exports the five masters sequentially. Add `-- Drift`, `-- Loop`, `-- Private`, `-- Split` or `-- Assembly` to render one film.
- `npm run reel:pulse` checks existing masters and combines them with their corresponding PCM tracks into `out/Mezair-Pulse.mp4`. Run after exporting all five. It copies the encoded picture and encodes the audio once across the chapter boundaries.

## Editing

The clock in `score.ts` represents each sixteenth as five or six frames. `stories.ts` gives the zero-based bar for each desktop shot. The Mesh shot lasts two bars and the outgoing mobile message lands one sixteenth before the next drop. The kick envelope also drives the camera. Update the score when moving actions so that the sound and picture stay locked. The last four bars are reserved for the instrument payoff and the Mezair wordmark.
