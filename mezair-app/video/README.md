# Mezair video

Standalone Remotion project for the Mezair sizzle reel and logo splash (1920x1080, 30fps).

```bash
npm install
npm run studio          # preview compositions
npm run render:splash   # out/mezair-logo-splash.mp4 (MezairLogoSplash, 6s, silent)
npm run render          # out/mezair-sizzle.mp4 (MezairSizzle)
```

## Logo splash motion

`MezairLogoSplash` uses `src/components/MezairMotionMark.tsx`. The mark's three paths are read
verbatim from `public/mezair-mark.svg` at render time (`src/components/mezair-mark-geometry.ts`),
so the motion version cannot drift from the approved artwork. The movement follows the mezair
itself: a gathered horse lifting its forehand twice while moving forward, then standing still.

| Time       | Beat                                                                                                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.05–1.15s | Formation: the ribbon sweeps down, the neck and head rise up from the hind foot, the foreleg follows. The mark sits slightly low and a little behind its resting position. |
| 1.1–1.9s   | First rise: the forehand pivots up around the planted hind foot (about 7.5°); the foreleg folds up and forward, slightly behind the body.                                  |
| 1.9–2.55s  | First landing: weight comes down and the mark advances forward.                                                                                                            |
| 2.55–3.2s  | Second, smaller rise (about 4.8°) with a smaller fold of the foreleg.                                                                                                      |
| 3.2–4.2s   | Settle: the second advance reaches the final position; the foreleg arrives last.                                                                                           |
| 3.35–4.45s | The `mezair` wordmark, then `may-ZAIR`, come in under the landed mark.                                                                                                     |
| 4.2–6.0s   | Hold. All transforms and masks are removed, so the canonical geometry renders unchanged.                                                                                   |

Timing is keyed in seconds in `MezairMotionMark.tsx` (`FOREHAND`, `ADVANCE`, `FORELEG`, `REVEAL`).
Every track ends on its identity value. The static `MezairMark` used in the sizzle is unchanged.
