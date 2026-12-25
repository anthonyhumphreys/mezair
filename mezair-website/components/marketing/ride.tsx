import type { CSSProperties } from "react";
import Link from "next/link";
import { getImageProps } from "next/image";
import { screen, type ScreenId } from "@/lib/screens";
import { RideScene } from "./scroll-scene";

type Beat = {
  name: string;
  title: string;
  body: string;
  link: [label: string, href: string];
  wide: ScreenId;
  narrow: ScreenId;
  /** How far the capture eases in on wide and phone layouts, and the point it eases towards on wide ones. */
  zoom: [wide: number, narrow: number];
  focus: string;
  kind?: "phone";
};

const beats: Beat[] = [
  {
    name: "Software factories",
    title: "Pull requests that write themselves.",
    body: "A software factory picks up new issues with your chosen label, builds the changes and runs the checks. You approve the merge. In beta.",
    link: ["Set up a factory", "/docs/desktop/software-factories"],
    wide: "factories-line",
    narrow: "factories-line-mobile",
    zoom: [0.5, 0.04],
    focus: "72% 34%"
  },
  {
    name: "Sync & Mesh",
    title: "Harness the other machines.",
    body: "Your laptop shouldn’t do all the pulling. Send jobs to the Mac in the office or the Linux box under the desk, and watch the output live.",
    link: ["Explore Sync & Mesh", "/sync"],
    wide: "mesh-jobs-stream",
    narrow: "mesh-jobs-stream",
    zoom: [0.1, 0.08],
    focus: "0% 80%"
  },
  {
    name: "iPhone companion",
    title: "Approve it from the sofa.",
    body: "Read the thread, inspect the commands and approve the next step from your iPhone.",
    link: ["Meet the companion", "/docs/desktop/companion-surfaces"],
    wide: "companion-chat",
    narrow: "companion-chat",
    zoom: [0.04, 0.04],
    focus: "50% 45%",
    kind: "phone"
  },
  {
    name: "Code review",
    title: "Catch it before it bolts.",
    body: "Get the verdict first, then the file and line behind each finding. Pick the ones that matter and ask an agent to fix them.",
    link: ["See how reviews work", "/docs/desktop/security-and-review"],
    wide: "surface-review",
    narrow: "surface-review-mobile",
    zoom: [0.3, 0.06],
    focus: "0% 28%"
  }
];

/** The capture's width follows from this and the space available, so Safari never has to infer it from the image. */
function ratio({ width, height }: { width: number; height: number }) {
  return width / height;
}

function Capture({ beat }: { beat: Beat }) {
  const wide = screen(beat.wide);
  const narrow = screen(beat.narrow);
  const image = (shot: typeof wide, sizes: string) =>
    getImageProps({ src: shot.file, alt: wide.alt, width: shot.width, height: shot.height, sizes }).props;
  const small = image(narrow, "92vw");
  const large = image(wide, "(min-width: 1312px) 960px, 65vw");
  return (
    <picture>
      <source media="(max-width: 800px), (max-width: 1100px) and (orientation: portrait)" srcSet={small.srcSet} sizes={small.sizes} width={small.width} height={small.height} />
      <img {...large} alt={wide.alt} />
    </picture>
  );
}

/** Four headline features, pinned and scrubbed by scroll. Each capture leaves the wall's slant and settles upright. */
export function Ride() {
  return (
    <RideScene className="ride">
      {beats.map((beat, index) => (
        <span key={beat.name} id={`ride-${index + 1}`} className="ride-mark" style={{ "--i": index } as CSSProperties} />
      ))}
      <div className="ride-pin">
        {beats.map((beat) => (
          <article key={beat.name} className="beat" data-kind={beat.kind}>
            <div className="wrap">
              <div className="beat-copy">
                <h2>{beat.title}</h2>
                <p className="lead">{beat.body}</p>
                <Link className="text-link" href={beat.link[1]}>
                  {beat.link[0]}
                </Link>
              </div>
              <div className="beat-shot" style={{ "--ratio": ratio(screen(beat.wide)), "--by-wide": beat.zoom[0], "--by-narrow": beat.zoom[1], "--focus-wide": beat.focus } as CSSProperties}>
                <Capture beat={beat} />
              </div>
            </div>
          </article>
        ))}
        <nav className="ride-steps wrap" aria-label="Headline features">
          {beats.map((beat, index) => (
            <a key={beat.name} href={`#ride-${index + 1}`}>
              {beat.name}
            </a>
          ))}
        </nav>
      </div>
    </RideScene>
  );
}
