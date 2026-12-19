import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** The transcript and this footer share a positioned column. Keep space for the
 * whole footer, including notices, attachments and multiline drafts. */
export function ChatComposerDock({
  children,
  viewportKey,
}: {
  children: ReactNode;
  /** Rebind when the transcript DOM node changes, without remounting the draft. */
  viewportKey?: string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const dock = ref.current;
    const frame = dock?.parentElement;
    const column = frame?.parentElement;
    const viewport = column?.querySelector<HTMLElement>('[data-chat-scroll-container]');
    if (!dock || !frame || !column || !viewport) return;
    const measure = () => {
      if (!viewport.clientHeight) return;
      const atEnd = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1;
      // Let tall footers scroll in short windows. Leave popovers unclipped otherwise.
      const limit = Math.floor(viewport.clientHeight * 0.7);
      const height = Math.ceil(dock.getBoundingClientRect().height);
      frame.style.maxHeight = `${limit}px`;
      frame.classList.toggle('is-scrollable', height > limit);
      const inset = `${Math.min(height, limit)}px`;
      if (column.style.getPropertyValue('--chat-dock-height') === inset) return;
      column.style.setProperty('--chat-dock-height', inset);
      const selection = viewport.ownerDocument.getSelection();
      if (atEnd && (selection?.isCollapsed || !viewport.contains(selection?.anchorNode ?? null))) {
        viewport.scrollTop = viewport.scrollHeight;
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    observer.observe(viewport);
    return () => {
      observer.disconnect();
      column.style.removeProperty('--chat-dock-height');
    };
  }, [viewportKey]);

  return (
    <div className="chat-composer-dock">
      <div ref={ref}>{children}</div>
    </div>
  );
}
