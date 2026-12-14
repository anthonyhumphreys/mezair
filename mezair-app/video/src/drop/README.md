# Drop on Approval

Use Node 22.6+ with npm in `mezair-app/video`. Install FFmpeg with libx264 and add it to PATH. The film was rendered on Apple Silicon with Chrome Headless Shell and ANGLE.

- `npm ci` installs the standalone video dependencies.
- `npm run studio` prepares the score and opens Remotion. Select DropOnApproval.
- `npm run render:drop` generates the 48 kHz WAV and streams 2,304 ordered frames to FFmpeg. The 4K60 master lands in `out/Mezair-Drop-on-Approval-v2.mp4`.
- `npm run kit` builds the standalone instrument in `out/Mezair-Pads.html`. Open locally and tap a pad or use the indicated keys.
- `npm run test:drop` rebuilds the mix and kit and checks duration, drop timing, pad coverage and transfer clearance.

The score in `score.ts` uses sixteenth notes at 150 BPM. One step lasts six frames. The approval pickup is frame 1,338 and the main drop is frame 1,344. Both the physical pads and the synth read the same hit list.

The film uses staged project data. The desktop shell comes from the repository’s `desktop-run-steps.webp` capture. The workflow, code review, security scan and mobile screens are animated reconstructions, and the encrypted transfer is a visual metaphor. The demo test count belongs to the fictional drum machine project.

## Overdrive (V3)

Run `npm run render:overdrive` for `out/Mezair-Overdrive-v3.mp4`. The original film and V2 exports are preserved. Run `npm run test:overdrive` to regenerate the score and check alignment.

At 180 BPM one beat is 20 frames. The mobile approval clicks at frame 1,115. The first drop lands at 1,120. The one-beat break starts at 1,440, the speaker returns at 1,460, and the double-time snare pattern begins in the bar at 1,520. The mark lands on the final kick at 1,920. The clip ends after 2,080 frames.

The event list in `overdrive-score.ts` drives both the synth and the 3D rig. The two bars inserted for the speaker use their own camera timeline. The other shots reuse the original choreography with a faster clock.
