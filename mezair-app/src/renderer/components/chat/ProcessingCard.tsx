import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ChevronRight,
  OctagonX,
  Pause,
  Terminal,
  Wrench,
  FilePenLine,
  GitFork,
  Sparkles,
} from 'lucide-react';
import { formatProcessingElapsed, type ProcessingState } from './processing-state';

const ProcessingActiveContext = createContext(false);
export const useProcessingActive = () => useContext(ProcessingActiveContext);

const labels: Record<ProcessingState, string> = {
  working: 'Working',
  waiting: 'Your input is needed',
  answering: 'Writing the answer',
  completed: 'Work completed',
  failed: 'Work failed',
  stopped: 'Work stopped',
  ended: 'Activity ended',
};
const activityIcons = {
  command_exec: Terminal,
  tool_call: Wrench,
  file_edit: FilePenLine,
  subagent_update: GitFork,
  thinking: Sparkles,
};

/**
 * The live mark shared by the turn card and a streaming answer: a forge dot
 * whose ring breathes while work continues and throws one ripple per strike.
 */
export function LiveGlyph({ strike = 0, size = 'md' }: { strike?: number; size?: 'sm' | 'md' }) {
  return (
    <span className={`live-glyph live-glyph--${size}`} aria-hidden="true">
      <span className="live-glyph-ring" />
      <span className="live-glyph-dot" />
      {strike > 0 && <span key={strike} className="live-glyph-strike" />}
    </span>
  );
}

/** Rolls the latest step into place, keeping the previous one long enough to leave. */
function StepTicker({ text }: { text: string }) {
  const [lines, setLines] = useState<{ current: string; previous: string | null; key: number }>({
    current: text,
    previous: null,
    key: 0,
  });
  useEffect(() => {
    setLines((value) =>
      value.current === text
        ? value
        : { current: text, previous: value.current, key: value.key + 1 },
    );
  }, [text]);
  return (
    <span className="processing-ticker min-w-0 block text-text-secondary">
      {lines.previous !== null && (
        <span
          key={`out-${lines.key}`}
          className="processing-ticker-line is-leaving"
          aria-hidden="true"
          onAnimationEnd={() => setLines((value) => ({ ...value, previous: null }))}
        >
          {lines.previous}
        </span>
      )}
      <span
        key={`in-${lines.key}`}
        className={`processing-ticker-line ${lines.key > 0 ? 'is-entering' : ''}`}
      >
        {lines.current}
      </span>
    </span>
  );
}

/** How long the live indicator keeps running after the last visible change. */
const AMBIENT_MOTION_QUIET_MS = 12_000;

export function ProcessingCard({
  state,
  detail,
  activity,
  failed,
  expanded,
  onToggle,
  startedAt,
  endedAt,
  children,
}: {
  state: ProcessingState;
  detail: string;
  activity?: string;
  failed: number;
  expanded: boolean;
  onToggle: () => void;
  startedAt?: string;
  endedAt?: string;
  children: ReactNode;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const detailsId = useId();
  const active = state === 'working';
  const successful = state === 'completed';
  const compact =
    active || successful || state === 'answering' || state === 'ended' || state === 'stopped';
  const [visible, setVisible] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  const duration = startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : NaN;
  const summary =
    Number.isFinite(duration) && duration >= 1000
      ? 'Worked for ' + formatProcessingElapsed(duration)
      : 'Worked';
  const [recentlyActive, setRecentlyActive] = useState(true);
  useEffect(() => {
    if (!active) return;
    setRecentlyActive(true);
    const timer = window.setTimeout(() => setRecentlyActive(false), AMBIENT_MOTION_QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [active, detail]);

  useEffect(() => {
    if (!active) return;
    const updateVisibility = () => setPageVisible(!document.hidden);
    updateVisibility();
    document.addEventListener('visibilitychange', updateVisibility);
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    if (cardRef.current) observer.observe(cardRef.current);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', updateVisibility);
    };
  }, [active]);

  const Icon =
    state === 'waiting'
      ? Pause
      : state === 'failed'
        ? OctagonX
        : active && activity
          ? (activityIcons[activity as keyof typeof activityIcons] ?? Wrench)
          : null;
  const title = active ? detail : state === 'stopped' || !compact ? labels[state] : summary;
  return (
    <ProcessingActiveContext.Provider value={active}>
      <div className="message-bubble flex min-w-0 justify-start">
        <div
          ref={cardRef}
          className="processing-card chat-work-card"
          data-open={expanded}
          data-processing-state={state}
          data-processing-compact={compact ? 'true' : undefined}
          data-processing-motion={
            active && visible && pageVisible && recentlyActive ? 'running' : 'paused'
          }
          data-processing-expanded={expanded ? 'true' : undefined}
        >
          {/* Announced outside the button so its accessible name does not mask the change. */}
          <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {labels[state]}
          </span>
          <button
            type="button"
            className="processing-card-header"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-label={`${expanded ? 'Collapse' : 'Expand'} processing details. ${labels[state]}. ${title}${failed > 0 ? `. ${failed} failed attempt${failed === 1 ? '' : 's'}` : ''}`}
          >
            {Icon && (
              <Icon size={15} className="processing-state-icon shrink-0" aria-hidden="true" />
            )}
            <span className="min-w-0">
              {active ? (
                <StepTicker text={title} />
              ) : (
                <span className="block truncate text-text-secondary">{title}</span>
              )}
              {!active && (
                <span className={compact ? 'sr-only' : 'mt-1 block truncate text-text-secondary'}>
                  {detail}
                </span>
              )}
            </span>
            <ChevronRight size={13} className="processing-chevron shrink-0" aria-hidden="true" />
          </button>
          <div id={detailsId} className="processing-details">
            {expanded && failed > 0 && successful ? (
              <p className="border-t border-border-subtle px-3 py-2 text-xs text-text-secondary">
                {failed} failed action{failed === 1 ? '' : 's'} during this run. The turn completed;
                command results are recorded below.
              </p>
            ) : null}
            {children}
          </div>
        </div>
      </div>
    </ProcessingActiveContext.Provider>
  );
}
