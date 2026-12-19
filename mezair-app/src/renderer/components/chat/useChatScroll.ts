import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  chatScrollPositionFromMetrics,
  getSessionStorage,
  readChatScrollPosition,
  scrollTopForChatPosition,
  writeChatScrollPosition,
  type ChatScrollPosition,
} from './chat-scroll-position';
import { getVisibleTurnAnchor } from './chat-scroll-anchor';

interface ChatScrollScopeState {
  key: string | null;
  position: ChatScrollPosition;
  restored: boolean;
}

export interface UseChatScrollOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  /** Stable workspace/thread identity. Pass null for an unsaved thread. */
  scopeKey: string | null;
  /** Pass entries (or another identity that changes with transcript content). */
  contentVersion?: unknown;
  /** Keep false until the active thread's history is hydrated. */
  contentReady: boolean;
}

export interface UseChatScrollResult {
  showJumpToLatest: boolean;
  jumpToLatest: () => void;
}

export function useChatScroll({
  containerRef,
  scopeKey,
  contentVersion,
  contentReady,
}: UseChatScrollOptions): UseChatScrollResult {
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const scopeStateRef = useRef<ChatScrollScopeState | null>(null);
  const shouldStickToBottomRef = useRef(true);
  const forcedPinnedScrollRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const lastPersistedRef = useRef<{ key: string | null; value: string } | null>(null);

  const persistPosition = useCallback((state: ChatScrollScopeState) => {
    const value = JSON.stringify(state.position);
    if (lastPersistedRef.current?.key === state.key && lastPersistedRef.current.value === value)
      return;
    if (writeChatScrollPosition(getSessionStorage(), state.key, state.position))
      lastPersistedRef.current = { key: state.key, value };
  }, []);

  const captureCurrentPosition = useCallback(
    (container: HTMLDivElement, state: ChatScrollScopeState) => {
      if (!state.restored) return;
      let position = chatScrollPositionFromMetrics(container);
      if (position.mode === 'offset') {
        position = { ...position, anchor: getVisibleTurnAnchor(container) };
      }
      state.position = position;
      shouldStickToBottomRef.current = position.mode === 'bottom';
      setShowJumpToLatest(position.mode !== 'bottom');
      persistPosition(state);
    },
    [persistPosition],
  );

  useLayoutEffect(() => {
    const container = containerRef.current;
    let state = scopeStateRef.current;
    if (!state || state.key !== scopeKey) {
      if (state?.restored) persistPosition(state);
      const savedPosition = readChatScrollPosition(getSessionStorage(), scopeKey);
      const initialPosition = savedPosition ?? { mode: 'bottom' as const };
      state = {
        key: scopeKey,
        position: initialPosition,
        restored: false,
      };
      scopeStateRef.current = state;
      shouldStickToBottomRef.current = initialPosition.mode === 'bottom';
      forcedPinnedScrollRef.current = false;
      setShowJumpToLatest(initialPosition.mode !== 'bottom');
    }

    if (!container || !contentReady) return;

    if (!state.restored) {
      const savedAnchor = state.position.mode === 'offset' ? state.position.anchor : undefined;
      const anchorTop = savedAnchor ? findTurnTop(container, savedAnchor.turnKey) : undefined;
      container.scrollTop = scrollTopForChatPosition(container, state.position, anchorTop);
      state.restored = true;
      lastScrollTopRef.current = container.scrollTop;
      shouldStickToBottomRef.current = state.position.mode === 'bottom';
      setShowJumpToLatest(state.position.mode !== 'bottom');
      persistPosition(state);
      return;
    }

    if (shouldStickToBottomRef.current && !hasTranscriptSelection(container)) {
      pinToBottom(container);
      lastScrollTopRef.current = container.scrollTop;
    } else {
      captureCurrentPosition(container, state);
    }
  }, [
    captureCurrentPosition,
    containerRef,
    contentReady,
    contentVersion,
    persistPosition,
    scopeKey,
  ]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !contentReady) return;

    let frame = 0;
    const onScroll = () => {
      const state = scopeStateRef.current;
      if (!state?.restored) return;
      const scrollTop = container.scrollTop;
      if (forcedPinnedScrollRef.current && scrollTop < lastScrollTopRef.current - 1) {
        // A user scroll up during the explicit smooth jump cancels the forced pin.
        forcedPinnedScrollRef.current = false;
      }
      lastScrollTopRef.current = scrollTop;
      if (forcedPinnedScrollRef.current) {
        state.position = { mode: 'bottom' };
        shouldStickToBottomRef.current = true;
        setShowJumpToLatest(false);
      } else {
        // Record intent immediately so a streamed update before the next frame
        // cannot pull someone reading history back to the bottom.
        state.position = chatScrollPositionFromMetrics(container);
        shouldStickToBottomRef.current = state.position.mode === 'bottom';
      }
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (scopeStateRef.current !== state) return;
        if (forcedPinnedScrollRef.current) persistPosition(state);
        else captureCurrentPosition(container, state);
      });
    };

    // The transcript is keyed by thread. A stable ref can point to a new DOM node.
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
      const state = scopeStateRef.current;
      if (state?.restored) persistPosition(state);
    };
  }, [captureCurrentPosition, containerRef, contentReady, persistPosition, scopeKey]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !contentReady || typeof ResizeObserver === 'undefined') return;

    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const state = scopeStateRef.current;
        if (!state?.restored) return;
        if (shouldStickToBottomRef.current && !hasTranscriptSelection(container)) {
          pinToBottom(container);
          lastScrollTopRef.current = container.scrollTop;
          state.position = { mode: 'bottom' };
          setShowJumpToLatest(false);
          persistPosition(state);
        } else {
          captureCurrentPosition(container, state);
        }
      });
    });
    observer.observe(container);
    const content = container.querySelector('[data-chat-transcript-content]');
    if (content) observer.observe(content, { box: 'border-box' });

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [captureCurrentPosition, containerRef, contentReady, persistPosition, scopeKey]);

  const jumpToLatest = useCallback(() => {
    shouldStickToBottomRef.current = true;
    forcedPinnedScrollRef.current = false;
    const state = scopeStateRef.current;
    if (state) {
      state.position = { mode: 'bottom' };
      persistPosition(state);
    }
    setShowJumpToLatest(false);

    const container = containerRef.current;
    if (!container) return;
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = reducedMotion ? 'auto' : 'smooth';
    forcedPinnedScrollRef.current = behavior === 'smooth';
    lastScrollTopRef.current = container.scrollTop;
    const request = { behavior, handled: false };
    container.dispatchEvent(new CustomEvent('mezair:transcript-end', { detail: request }));
    if (!request.handled) container.scrollTo({ top: container.scrollHeight, behavior });
  }, [containerRef, persistPosition]);

  return { showJumpToLatest, jumpToLatest };
}

function pinToBottom(container: HTMLDivElement): void {
  const bottom = Math.max(0, container.scrollHeight - container.clientHeight);
  // Rewriting scrollTop at the end of a trackpad gesture interrupts Chromium's
  // scrolling even when nothing grew. Only correct an actual layout change.
  if (Math.abs(container.scrollTop - bottom) > 1) container.scrollTop = bottom;
}

function findTurnTop(container: HTMLDivElement, turnKey: string): number | undefined {
  const turns = container.querySelectorAll<HTMLElement>('[data-chat-turn-key]');
  const turn = Array.from(turns).find((candidate) => candidate.dataset.chatTurnKey === turnKey);
  if (!turn) return undefined;
  const containerTop = container.getBoundingClientRect().top + container.clientTop;
  return turn.getBoundingClientRect().top - containerTop + container.scrollTop;
}

function hasTranscriptSelection(container: HTMLDivElement): boolean {
  const selection = container.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed) return false;
  return container.contains(selection.anchorNode) || container.contains(selection.focusNode);
}
