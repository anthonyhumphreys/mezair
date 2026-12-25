"use client";

import { useEffect, useRef, type FocusEvent, type ReactNode } from "react";

/** Matches the media query that pins the ride in marketing.css. */
const MOTION = "(prefers-reduced-motion: no-preference)";
const PINNED = `${MOTION} and (min-height: 520px)`;

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const span = (value: number, from: number, to: number) => clamp((value - from) / (to - from));
const settle = (value: number) => 1 - (1 - value) ** 3;
const leave = (value: number) => value ** 2;

/** Calls `draw` at most once a frame, only while the element is near the viewport and `query` matches. */
function watchScroll(node: HTMLElement, query: string, draw: () => void) {
  const media = window.matchMedia(query);
  let frame = 0;
  let near = false;
  const request = () => {
    if (!near || !media.matches || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  };
  const observer = new IntersectionObserver(
    ([entry]) => {
      near = entry.isIntersecting;
      request();
    },
    { rootMargin: "50% 0px" }
  );
  observer.observe(node);
  window.addEventListener("scroll", request, { passive: true });
  window.addEventListener("resize", request);
  media.addEventListener("change", request);
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener("scroll", request);
    window.removeEventListener("resize", request);
    media.removeEventListener("change", request);
  };
}

/** Slides the wall's columns past each other as the hero scrolls away. */
export function WallDrift({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    return watchScroll(node, MOTION, () => {
      node.style.setProperty("--drift", clamp(window.scrollY / 1400).toFixed(4));
    });
  }, []);
  return (
    <div ref={ref} className="wall">
      {children}
    </div>
  );
}

/**
 * Scrubs the pinned feature scene. CSS owns the layout and the pin; this only
 * writes how far each beat has arrived, settled and left. Without motion,
 * JavaScript or enough height, the beats are ordinary stacked sections.
 */
export function RideScene({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const root = ref.current;
    const pin = root?.querySelector<HTMLElement>(".ride-pin");
    if (!root || !pin) return;
    const beats = [...root.querySelectorAll<HTMLElement>(".beat")];
    const steps = [...root.querySelectorAll<HTMLElement>(".ride-steps a")];
    return watchScroll(root, PINNED, () => {
      const top = root.getBoundingClientRect().top;
      const view = pin.offsetHeight;
      // Beats start 90% of a screen apart; keep in step with --beat in marketing.css.
      const t = -top / (view * 0.9);
      const active = Math.min(beats.length - 1, Math.max(0, Math.floor(t + 0.2)));
      beats.forEach((beat, index) => {
        const q = t - index;
        const last = index === beats.length - 1;
        // The first beat arrives while the scene itself scrolls into view.
        const arrive = index === 0 ? span(top / view, 0.9, 0.1) : span(q, -0.38, 0);
        const text = index === 0 ? span(top / view, 0.5, 0.1) : span(q, -0.18, 0);
        const set = (name: string, value: number) => beat.style.setProperty(name, value.toFixed(4));
        set("--in", settle(arrive));
        set("--out", last ? 0 : leave(span(q, 0.6, 1)));
        set("--text", last ? text : Math.min(text, 1 - span(q, 0.62, 0.78)));
        set("--zoom", span(q, 0, 0.62));
        beat.toggleAttribute("data-active", index === active);
        steps[index]?.toggleAttribute("data-active", index === active);
      });
    });
  }, []);

  // Tabbing to a link in a beat that is off stage brings that beat on.
  const reveal = (event: FocusEvent<HTMLElement>) => {
    const beat = event.target.closest<HTMLElement>(".beat");
    if (!beat || beat.hasAttribute("data-active") || !window.matchMedia(PINNED).matches) return;
    const index = [...event.currentTarget.querySelectorAll(".beat")].indexOf(beat);
    event.currentTarget.querySelectorAll(".ride-mark")[index]?.scrollIntoView();
  };

  return (
    <section ref={ref} className={className} onFocus={reveal}>
      {children}
    </section>
  );
}
