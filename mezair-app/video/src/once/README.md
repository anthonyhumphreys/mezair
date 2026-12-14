# Mezair — Once

A customer buys £84 headphones, taps once and gets two receipts. The same order travels from a Linear report to a mobile test request, a shared thread, a pair of cloud investigations, code and security review and a human merge. The final shot comes back to the original purchase.

## Rebuild on macOS

Run from the video directory with the existing npm dependencies, Node with TypeScript stripping, Python 3.13, afconvert, ffmpeg with libx264 and aac_at, and ffprobe. Install GarageBand's **02 Electro House** and **03 Dubstep** Apple Loops libraries. Set APPLE_LOOPS if their parent directory differs from `/Library/Audio/Apple Loops/Apple`. The source recordings are read locally.

```sh
python3 -m venv "$HOME/.venvs/mezair-once"
source "$HOME/.venvs/mezair-once/bin/activate"
python3 -m pip install numpy==2.5.5 scipy==1.18.1 pedalboard==0.9.26
npm run render:once
```

The command runs the replay, builds the score, tests the timing, renders the Once composition and checks the playback timestamps in both MP4s. The outputs are `out/Mezair-Once.mp4`, `out/Mezair-Once-1080p.mp4` and the standalone soundtrack `out/Mezair-Once.m4a`.

For a faster pass, run `npm run test:once` followed by `npm run proof:once` to sample one frame per beat in `out/once-proof`. Generate the score before opening Once in Remotion Studio.

## Edit notes

The 144 BPM arrangement has 25 frames per beat at 60 fps. The audio runs at 48 kHz, giving 20,000 samples per beat. The kick pattern switches to half time on the duplicate charge, the mobile replay and the worker crash. Bars 42–43 leave room for the review, and the final hook returns at bar 46. Bar numbers start at zero. The tests compare transients in the rendered PCM mix with the animation cues.

The UI, people, thread, cloud sessions, skill panels and pull request are staged for the film. The result counts come from `scripts/once-replay.py`. Two SQLite databases model the shop and a gateway that deduplicates payment keys. The replay drops the local receipt after the gateway commits, reopens the databases and synchronizes two retry workers at a barrier. It also checks changed amounts and seller isolation. The test assumes the gateway retains its keys throughout the replay. It makes no network calls or real charges.
