# The Last Seat

A 48-second, 4K60 Mezair film. Use Node 22.6+, Python 3 with SQLite 3.35+ and FFmpeg with libx264 in the video workspace.

- `npm run render:seat` runs the local race fixture, synthesizes the stereo score and exports `out/Mezair-The-Last-Seat.mp4`.
- `npm run test:seat` reruns the experiment and checks the film's evidence and cue timing.
- `npm run studio` opens Remotion. Choose LastSeat.

## What the replay shows

Two threads model separate checkout workers. Each has its own local mutex and database connection. A barrier forces both to observe the free seat before either write. Both report success on the unconditional write. The corrected version runs two concurrent conditional updates on one SQLite database. Only the winner receives a returned row. The replay maps results to HTTP statuses and repeats the corrected test 100 times in a temporary database. The renderer reads the statement, statuses and trial count from the generated replay fixture.

The venue, booking incident, people, thread, PR #482, CI and GitHub merge are fictional. The computer screens are animated reconstructions. The demo does not call a provider or change a repository on GitHub.

The 180 BPM soundtrack uses five frames per sixteenth. The three pickup cues are frames 1,035, 1,755 and 2,555. Each is followed by a kick five frames later.
