import {
  memo,
  useState,
  useRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Cloud,
  File as FileIcon,
  Image as ImageIcon,
  Hammer,
  ListChecks,
  Loader2,
  Paperclip,
  Plus,
  Send,
  SlidersHorizontal,
  Sparkles,
  Zap,
  X,
} from 'lucide-react';
import type {
  AgentProvider,
  ChatAttachment,
  ChatBusyEnterAction,
  ChatAttachmentInput,
  ChatFileMentionSearchResult,
  ChatFollowUpIntent,
  ChatFollowUpResult,
  CodexRegisteredSkill,
  CodexMode,
  ReasoningEffort,
} from '../../../shared/types';
import {
  DEFAULT_CODEX_MODEL,
  CODEX_REASONING_EFFORTS,
  REASONING_EFFORTS,
} from '../../../shared/codex-models';
import { ProviderCloudDialog } from './ProviderCloudDialog';
import { VoiceInputButton } from './VoiceInputButton';
import { ContextMeter, type ChatContextUsage } from './ContextMeter';
import { ModelPicker } from './ModelPicker';
import type { ModelPickerPreferences } from '../../../shared/model-picker';
import type { ChatModelOption } from '../../utils/chat-model-options';
import {
  ComposerSendControl,
  ComposerStopButton,
  type ComposerSendOption,
} from './ComposerSendControl';
import { ChatAccessLevelChip } from './ChatAccessLevelChip';
import {
  ChatComposerEditor,
  ChatComposerFooter,
  ChatComposerFrame,
  ChatComposerSurface,
} from './shared/ChatPresentation';
import type { ChatAccessOption } from './thread-access';
import {
  agentProviderLabel,
  isDesktopChatOnlyProvider,
  isAcpAgentProvider,
  type AcpAgentProvider,
} from '../../../shared/agent-providers';
import { slugForDomId } from '../../utils/dom-id';
import { getNextListboxIndex } from '../../utils/list-navigation';
import { EXECUTION_STRATEGIES, type ExecutionStrategy } from '../../utils/execution-strategy';
import {
  appendComposerPrefill,
  getFollowUpFeedback,
  isCurrentComposerDraft,
  matchesSubmittedDraft,
  type ComposerDraftVersion,
} from './chat-composer-intent';
import { useComposerAutosize, type ComposerAutosizeBounds } from './composer-autosize';

// Stable defaults: effects key on these props, so a fresh [] per render would loop.
const NO_REPO_IDS: string[] = [];
const NO_QUICK_PROMPTS: ChatQuickPrompt[] = [];
const NO_SLASH_COMMANDS: ChatSlashCommand[] = [];

type BusySendChoice = 'guide' | 'queue' | 'side';
type IdleSendChoice = 'send' | 'side';

const MAX_ATTACHMENT_COUNT = 10;
const MAX_RENDERER_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const FILE_MENTION_SEARCH_LIMIT = 24;
const FILE_MENTION_MENU_ID = 'chat-file-mention-menu';
const SLASH_COMMAND_MENU_ID = 'chat-slash-command-menu';
const SKILL_MENTION_MENU_ID = 'chat-skill-mention-menu';
const COMPACT_FOOTER_MAX_WIDTH = 600;
const VERY_COMPACT_FOOTER_MAX_WIDTH = 420;
const COMPOSER_EDITOR_BOUNDS: ComposerAutosizeBounds = { minHeight: 76, maxHeight: 200 };
const SEND_SHORTCUT =
  typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? '⌘ Enter' : 'Ctrl Enter';

interface ActiveFileMention {
  start: number;
  end: number;
  query: string;
}

interface ActiveTextTrigger {
  start: number;
  end: number;
  query: string;
}

interface FollowUpSubmission extends ComposerDraftVersion {
  requestId: string;
  intent: ChatFollowUpIntent;
  message: string;
  attachments?: ChatAttachment[];
}

interface FollowUpComposerFeedback {
  kind: 'success' | 'error' | 'uncertain';
  message: string;
}

export interface ChatQuickPrompt {
  id: string;
  label: string;
  prompt: string;
}

export interface ChatSlashCommand {
  id: string;
  command: string;
  label: string;
  description: string;
  insertText?: string;
}

interface ChatComposerKeyEvent {
  busy?: boolean;
  key: string;
  shiftKey: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

interface ChatInputProps {
  /**
   * May return a promise resolving to `false` (or `false` synchronously) when
   * the provider could not accept the message — the draft is then preserved
   * (H2). Any other result clears the composer.
   */
  onSend: (
    message: string,
    attachments?: ChatAttachment[],
  ) => void | boolean | Promise<void | boolean>;
  onStop?: () => void;
  destinationBlocked?: boolean;
  providerRestriction?: string;
  disabled: boolean;
  busy?: boolean;
  followUpCapabilities?: { guide: boolean; queue: boolean };
  onFollowUp?: (
    intent: ChatFollowUpIntent,
    message: string,
    attachments: ChatAttachment[] | undefined,
    requestId: string,
  ) => Promise<ChatFollowUpResult>;
  sideQuestionAvailable?: boolean;
  onSideQuestion?: (message: string, attachments?: ChatAttachment[]) => Promise<boolean>;
  personaColour: string;
  model?: string;
  modelProvider?: AgentProvider;
  modelOptions?: ChatModelOption[];
  modelPickerPreferences?: ModelPickerPreferences;
  onModelChange?: (
    model: string,
    provider: AgentProvider,
    reasoningEffort?: ReasoningEffort,
  ) => void;
  reasoningLevel?: ReasoningEffort;
  reasoningOptions?: ReasoningEffort[];
  onReasoningChange?: (level: ReasoningEffort) => void;
  executionStrategy?: ExecutionStrategy;
  onExecutionStrategyChange?: (strategy: ExecutionStrategy) => void;
  codexMode?: CodexMode;
  onCodexModeChange?: (mode: CodexMode) => void;
  codexModeDisabled?: boolean;
  /** H9 — provider-truthful access options for the chip (ACP mode lists). */
  accessOptions?: ChatAccessOption[];
  /** H9 — provider-side mode actually applied by the session, when known. */
  accessAppliedMode?: string;
  accessRequestedMode?: string;
  accessSelectionError?: string;
  /** H9 — full-option selector so 'plan' can route via collaboration mode. */
  onAccessOptionSelect?: (option: ChatAccessOption) => void;
  collaborationMode?: 'default' | 'plan';
  onCollaborationModeChange?: (mode: 'default' | 'plan') => void;
  fastMode?: boolean;
  fastModeAvailable?: boolean;
  onFastModeChange?: (enabled: boolean) => void;
  contextControls?: ReactNode;
  /** Agent and destination controls, grouped with conversation context. */
  leadingControls?: ReactNode;
  cloudWorkspaceId?: string;
  cloudExchange?: import('./cloud-exchange').CloudExchange;
  /** The selected agent and destination stay visible while setup is closed. */
  setupSummary?: string;
  onPrefillApplied?: (id: string) => void;
  onPrefillTextApplied?: (id: string) => void;
  prefill?: {
    id: string;
    text: string;
    textApplied?: boolean;
    attachments?: ChatAttachment[];
  } | null;
  draftKey?: string;
  allowAttachments?: boolean;
  messagePlaceholder?: string;
  mentionRepoIds?: string[];
  quickPrompts?: ChatQuickPrompt[];
  slashCommands?: ChatSlashCommand[];
  focusRequest?: number;
  /**
   * CH8 — shows the "/ commands · @ files · $ skills" hint + help popover
   * under the composer. Intended for empty threads.
   */
  showSyntaxHint?: boolean;
  /** What plain Enter does while the agent is working (Settings → Chat). */
  busyEnterAction?: ChatBusyEnterAction;
  /** Context-window fill reported for the latest turn. */
  contextUsage?: ChatContextUsage | null;
}

function ChatInputImpl({
  onSend,
  onStop,
  destinationBlocked = false,
  providerRestriction,
  disabled,
  busy,
  followUpCapabilities,
  onFollowUp,
  sideQuestionAvailable = false,
  onSideQuestion,
  model = DEFAULT_CODEX_MODEL,
  modelProvider = 'codex',
  modelOptions = [],
  modelPickerPreferences,
  onModelChange,
  reasoningLevel = 'medium',
  reasoningOptions,
  onReasoningChange,
  executionStrategy = 'auto',
  onExecutionStrategyChange,
  codexMode = 'on-request',
  onCodexModeChange,
  codexModeDisabled = false,
  accessOptions,
  accessAppliedMode,
  accessRequestedMode,
  accessSelectionError,
  onAccessOptionSelect,
  collaborationMode = 'default',
  onCollaborationModeChange,
  fastMode = false,
  fastModeAvailable = false,
  onFastModeChange,
  contextControls,
  leadingControls,
  cloudWorkspaceId,
  cloudExchange,
  setupSummary = 'Chat setup',
  prefill,
  onPrefillApplied,
  onPrefillTextApplied,
  draftKey,
  allowAttachments = true,
  messagePlaceholder,
  mentionRepoIds = NO_REPO_IDS,
  quickPrompts = NO_QUICK_PROMPTS,
  slashCommands = NO_SLASH_COMMANDS,
  focusRequest = 0,
  busyEnterAction = 'guide',
  contextUsage = null,
  showSyntaxHint = false,
}: ChatInputProps) {
  const [value, setValue] = useState(() => loadDraft(draftKey));
  const [attachments, setAttachments] = useState<ChatAttachment[]>(() =>
    loadAttachmentDraft(draftKey),
  );
  const completedPrefillRef = useRef<string | null>(null);
  const recoveryBlocked = Boolean(
    completedPrefillRef.current !== prefill?.id &&
    prefill?.attachments?.some(
      (item) =>
        !attachments.some((entry) => getAttachmentDedupKey(entry) === getAttachmentDedupKey(item)),
    ),
  );
  const buildModeRequired =
    isDesktopChatOnlyProvider(modelProvider) && collaborationMode === 'plan';
  const sendBlocked =
    destinationBlocked || recoveryBlocked || buildModeRequired || !!providerRestriction;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const allowAttachmentsRef = useRef(allowAttachments);
  allowAttachmentsRef.current = allowAttachments;
  const [attachmentPreviews, setAttachmentPreviews] = useState<Record<string, string>>({});
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [standardFeedback, setStandardFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);
  const [followUpFeedback, setFollowUpFeedback] = useState<FollowUpComposerFeedback | null>(null);
  const [uncertainFollowUps, setUncertainFollowUps] = useState<FollowUpSubmission[]>([]);
  const [pendingFollowUpId, setPendingFollowUpId] = useState<string | null>(null);
  const [standardSendPending, setStandardSendPending] = useState(false);
  const [sideQuestionPending, setSideQuestionPending] = useState(false);
  const [busySendChoice, setBusySendChoice] = useState<BusySendChoice>(
    busyEnterAction === 'queue' ? 'queue' : 'guide',
  );
  useEffect(() => {
    if (busyEnterAction !== 'newline') setBusySendChoice(busyEnterAction);
  }, [busyEnterAction]);
  const [idleSendChoice, setIdleSendChoice] = useState<IdleSendChoice>('send');
  const [pendingFollowUpIntent, setPendingFollowUpIntent] = useState<ChatFollowUpIntent | null>(
    null,
  );
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [preparingAttachments, setPreparingAttachments] = useState(false);
  const [fileMention, setFileMention] = useState<ActiveFileMention | null>(null);
  const [fileMentionResults, setFileMentionResults] = useState<ChatFileMentionSearchResult[]>([]);
  const [fileMentionLoading, setFileMentionLoading] = useState(false);
  const [fileMentionError, setFileMentionError] = useState<string | null>(null);
  const [selectedFileMentionIndex, setSelectedFileMentionIndex] = useState(0);
  const [slashCommand, setSlashCommand] = useState<ActiveTextTrigger | null>(null);
  const [selectedSlashCommandIndex, setSelectedSlashCommandIndex] = useState(0);
  const [skillMention, setSkillMention] = useState<ActiveTextTrigger | null>(null);
  const [registeredSkills, setRegisteredSkills] = useState<CodexRegisteredSkill[]>([]);
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [skillMentionLoading, setSkillMentionLoading] = useState(false);
  const [skillMentionError, setSkillMentionError] = useState<string | null>(null);
  const [selectedSkillMentionIndex, setSelectedSkillMentionIndex] = useState(0);
  const [dragDepth, setDragDepth] = useState(0);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [cloudScope, setCloudScope] = useState<{ workspaceId: string; draftKey?: string }>();
  const [syntaxHelpOpen, setSyntaxHelpOpen] = useState(false);
  const [compactFooter, setCompactFooter] = useState(true);
  const [veryCompactFooter, setVeryCompactFooter] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerWidthRef = useRef<HTMLDivElement>(null);
  const previousComposerWidthRef = useRef<number | null>(null);
  const contextTriggerRef = useRef<HTMLButtonElement>(null);
  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;
  const draftRevisionRef = useRef(0);
  const followUpPendingRef = useRef<{ requestId: string; draftKey?: string } | null>(null);
  const uncertainFollowUpsRef = useRef<FollowUpSubmission[]>(uncertainFollowUps);
  uncertainFollowUpsRef.current = uncertainFollowUps;
  const standardSendPendingRef = useRef<string | null>(null);
  const sideQuestionPendingRef = useRef<string | null>(null);
  const prefillAppliedRef = useRef<string | null>(null);
  // Mirrors `value` for the async send path — lets the deferred clear bail out
  // when the user kept typing while the provider was deciding (H2).
  const valueRef = useRef(value);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const syntaxHelpRef = useRef<HTMLDivElement>(null);
  const skipNextDraftSaveRef = useRef(false);
  const skipNextAttachmentSaveRef = useRef(false);
  const mentionRepoKey = mentionRepoIds.join('\0');
  const draggingFiles = dragDepth > 0;

  const markDraftChanged = useCallback(() => {
    draftRevisionRef.current += 1;
  }, []);
  const currentDraftVersion = useCallback(
    (): ComposerDraftVersion => ({
      draftKey: draftKeyRef.current,
      revision: draftRevisionRef.current,
    }),
    [],
  );
  const rememberUncertainFollowUp = useCallback((submission: FollowUpSubmission) => {
    const next = [
      ...uncertainFollowUpsRef.current.filter((item) => item.requestId !== submission.requestId),
      submission,
    ];
    uncertainFollowUpsRef.current = next;
    setUncertainFollowUps(next);
  }, []);
  const resolveUncertainFollowUp = useCallback((requestId: string) => {
    const next = uncertainFollowUpsRef.current.filter((item) => item.requestId !== requestId);
    uncertainFollowUpsRef.current = next;
    setUncertainFollowUps(next);
  }, []);

  useEffect(() => {
    if (!contextMenuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (!contextMenuRef.current?.contains(event.target as Node)) setContextMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        setContextMenuOpen(false);
        contextTriggerRef.current?.focus();
      }
    };

    contextMenuRef.current
      ?.querySelector<HTMLElement>(
        '[role="dialog"] button:not(:disabled), [role="dialog"] select:not(:disabled)',
      )
      ?.focus();

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [contextMenuOpen]);

  useEffect(() => {
    if (!syntaxHelpOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (!syntaxHelpRef.current?.contains(event.target as Node)) setSyntaxHelpOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSyntaxHelpOpen(false);
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [syntaxHelpOpen]);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  const composerAutosize = useComposerAutosize(textareaRef, COMPOSER_EDITOR_BOUNDS);

  // Every committed value (typing, paste, voice, prefill, draft switch, send-clear) fits once,
  // before paint, and applies any focus or caret follow-up against the committed text.
  useLayoutEffect(() => {
    composerAutosize.flush();
  }, [composerAutosize, value]);

  useEffect(() => {
    const composer = composerWidthRef.current;
    if (!composer) return;

    const updateLayout = (width: number) => {
      setCompactFooter(width < COMPACT_FOOTER_MAX_WIDTH);
      setVeryCompactFooter(width <= VERY_COMPACT_FOOTER_MAX_WIDTH);
      const previousWidth = previousComposerWidthRef.current;
      previousComposerWidthRef.current = width;
      if (previousWidth !== null && Math.abs(width - previousWidth) > 0.5) {
        composerAutosize.schedule();
      }
    };

    updateLayout(composer.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) updateLayout(entry.contentRect.width);
    });
    observer.observe(composer);
    return () => observer.disconnect();
  }, [composerAutosize]);

  const clearComposer = useCallback(() => {
    markDraftChanged();
    setValue('');
    valueRef.current = '';
    setAttachments([]);
    setAttachmentPreviews({});
    setAttachmentError(null);
    setFileMention(null);
    setFileMentionResults([]);
    setFileMentionError(null);
    setSlashCommand(null);
    setSkillMention(null);
    setSkillMentionError(null);
    clearDraft(draftKey);
  }, [draftKey, markDraftChanged]);

  const handleSend = useCallback(async () => {
    if (sendBlocked) return;
    const trimmed = value.trim();
    if (
      (!trimmed && attachments.length === 0) ||
      disabled ||
      busy ||
      preparingAttachments ||
      standardSendPendingRef.current
    ) {
      return;
    }

    const sendId = crypto.randomUUID();
    const submittedVersion: ComposerDraftVersion = {
      draftKey: draftKeyRef.current,
      revision: draftRevisionRef.current,
    };
    standardSendPendingRef.current = sendId;
    setStandardSendPending(true);
    setStandardFeedback(null);

    try {
      const accepted = await onSend(
        trimmed,
        attachments.length ? copyAttachments(attachments) : undefined,
      );
      const key = submittedVersion.draftKey;
      if (draftKeyRef.current !== key) {
        if (
          accepted !== false &&
          key &&
          matchesSubmittedDraft(value, attachments, loadDraft(key), loadAttachmentDraft(key))
        )
          clearDraft(key);
        return;
      }
      if (accepted === false) {
        setStandardFeedback({
          kind: 'error',
          message: 'The message was not accepted. Your draft is still here.',
        });
        return;
      }
      // Returning to the source thread reloads its draft and resets the pending id.
      if (
        isCurrentComposerDraft(submittedVersion, currentDraftVersion()) ||
        (key &&
          standardSendPendingRef.current === null &&
          matchesSubmittedDraft(value, attachments, valueRef.current, attachmentsRef.current))
      )
        clearComposer();
    } catch {
      if (draftKeyRef.current === submittedVersion.draftKey) {
        setStandardFeedback({
          kind: 'error',
          message: 'Could not confirm that the message was sent. Your draft is still here.',
        });
      }
    } finally {
      if (standardSendPendingRef.current === sendId) {
        standardSendPendingRef.current = null;
        if (draftKeyRef.current === submittedVersion.draftKey) setStandardSendPending(false);
      }
    }
  }, [
    value,
    attachments,
    disabled,
    busy,
    preparingAttachments,
    sendBlocked,
    onSend,
    clearComposer,
    currentDraftVersion,
  ]);

  const handleFollowUp = useCallback(
    async (intent: ChatFollowUpIntent, retry?: FollowUpSubmission) => {
      if (buildModeRequired || (!retry && recoveryBlocked)) return;
      if (
        disabled ||
        !onFollowUp ||
        followUpPendingRef.current ||
        (!retry &&
          (!busy ||
            preparingAttachments ||
            !followUpCapabilities?.[intent] ||
            uncertainFollowUpsRef.current.some((submission) =>
              isCurrentComposerDraft(submission, currentDraftVersion()),
            )))
      ) {
        return;
      }

      const message = retry?.message ?? value.trim();
      const submittedAttachments = retry ? (retry.attachments ?? []) : copyAttachments(attachments);
      if (!retry && !message && submittedAttachments.length === 0) return;

      const submission: FollowUpSubmission = retry ?? {
        requestId: `chat-follow-up-${crypto.randomUUID()}`,
        intent,
        message,
        attachments: submittedAttachments.length > 0 ? submittedAttachments : undefined,
        draftKey: draftKeyRef.current,
        revision: draftRevisionRef.current,
      };

      followUpPendingRef.current = {
        requestId: submission.requestId,
        draftKey: submission.draftKey,
      };
      setPendingFollowUpId(submission.requestId);
      setPendingFollowUpIntent(submission.intent);
      setFollowUpFeedback({
        kind: 'success',
        message: retry
          ? 'Checking the previous send with the same request ID…'
          : 'Sending follow-up…',
      });
      setStandardFeedback(null);

      try {
        const result = await onFollowUp(
          submission.intent,
          submission.message,
          submission.attachments ? copyAttachments(submission.attachments) : undefined,
          submission.requestId,
        );
        if (draftKeyRef.current !== submission.draftKey) return;

        if (result.requestId !== submission.requestId || result.intent !== submission.intent) {
          rememberUncertainFollowUp(submission);
          setFollowUpFeedback({
            kind: 'uncertain',
            message: 'Delivery could not be confirmed. Retry this exact message safely.',
          });
          return;
        }

        const feedback = getFollowUpFeedback(result);
        resolveUncertainFollowUp(submission.requestId);
        if (feedback.kind === 'error') {
          setFollowUpFeedback({
            ...feedback,
            message: `${feedback.message} Your draft is still here.`,
          });
          return;
        }

        const sameDraft = isCurrentComposerDraft(submission, currentDraftVersion());
        setFollowUpFeedback({
          ...feedback,
          message: sameDraft
            ? feedback.message
            : `${feedback.message} Your newer draft is unchanged.`,
        });
        if (sameDraft) clearComposer();
      } catch {
        if (draftKeyRef.current !== submission.draftKey) return;
        rememberUncertainFollowUp(submission);
        setFollowUpFeedback({
          kind: 'uncertain',
          message: 'Delivery could not be confirmed. Retry this exact message safely.',
        });
      } finally {
        if (
          followUpPendingRef.current?.requestId === submission.requestId &&
          followUpPendingRef.current.draftKey === submission.draftKey
        ) {
          followUpPendingRef.current = null;
          if (draftKeyRef.current === submission.draftKey) {
            setPendingFollowUpId(null);
            setPendingFollowUpIntent(null);
          }
        }
      }
    },
    [
      attachments,
      busy,
      clearComposer,
      disabled,
      followUpCapabilities,
      onFollowUp,
      preparingAttachments,
      buildModeRequired,
      recoveryBlocked,
      value,
      currentDraftVersion,
      rememberUncertainFollowUp,
      resolveUncertainFollowUp,
    ],
  );

  const handleSideQuestion = useCallback(async () => {
    if (sendBlocked) return;
    const message = value.trim();
    if (
      disabled ||
      !sideQuestionAvailable ||
      !onSideQuestion ||
      sideQuestionPendingRef.current ||
      (!message && attachments.length === 0) ||
      preparingAttachments
    ) {
      return;
    }

    const requestId = crypto.randomUUID();
    const submittedVersion: ComposerDraftVersion = {
      draftKey: draftKeyRef.current,
      revision: draftRevisionRef.current,
    };
    sideQuestionPendingRef.current = requestId;
    setSideQuestionPending(true);
    setStandardFeedback(null);

    try {
      const accepted = await onSideQuestion(
        message,
        attachments.length ? copyAttachments(attachments) : undefined,
      );
      if (draftKeyRef.current !== submittedVersion.draftKey) return;
      if (!accepted) {
        setStandardFeedback({
          kind: 'error',
          message: 'The read-only side question was not started. Your draft is still here.',
        });
        return;
      }
      const sameDraft = isCurrentComposerDraft(submittedVersion, currentDraftVersion());
      setStandardFeedback({
        kind: 'success',
        message: sameDraft
          ? 'Read-only side question started.'
          : 'Read-only side question started. Your newer draft is unchanged.',
      });
      if (sameDraft) clearComposer();
    } catch {
      if (draftKeyRef.current === submittedVersion.draftKey) {
        setStandardFeedback({
          kind: 'error',
          message: 'Could not start the side question. Your draft is still here.',
        });
      }
    } finally {
      if (sideQuestionPendingRef.current === requestId) {
        sideQuestionPendingRef.current = null;
        if (draftKeyRef.current === submittedVersion.draftKey) setSideQuestionPending(false);
      }
    }
  }, [
    attachments,
    clearComposer,
    disabled,
    onSideQuestion,
    preparingAttachments,
    sendBlocked,
    sideQuestionAvailable,
    value,
    currentDraftVersion,
  ]);

  const refreshComposerTriggers = useCallback(
    (nextValue: string, selectionStart: number | null) => {
      const nextFileMention = allowAttachments
        ? findActiveFileMention(nextValue, selectionStart)
        : null;
      const nextSlashCommand = nextFileMention
        ? null
        : findActiveSlashCommand(nextValue, selectionStart);
      const nextSkillMention =
        nextFileMention || nextSlashCommand
          ? null
          : findActiveSkillMention(nextValue, selectionStart);

      setFileMention(nextFileMention);
      setSlashCommand(nextSlashCommand);
      setSkillMention(nextSkillMention);
    },
    [allowAttachments],
  );

  const handleTextChange = useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>) => {
      const nextValue = event.target.value;
      markDraftChanged();
      setStandardFeedback(null);
      setFollowUpFeedback(null);
      setValue(nextValue);
      refreshComposerTriggers(nextValue, event.target.selectionStart);
    },
    [markDraftChanged, refreshComposerTriggers],
  );

  const handleTextareaSelection = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    refreshComposerTriggers(value, textarea.selectionStart);
  }, [refreshComposerTriggers, value]);

  const addFiles = useCallback(
    async (files: File[]) => {
      if (disabled || files.length === 0) return;
      if (!allowAttachments) {
        setAttachmentError('Files are not available in temporary chats.');
        return;
      }

      const remainingSlots = MAX_ATTACHMENT_COUNT - attachments.length;
      if (remainingSlots <= 0) {
        setAttachmentError(`Attach up to ${MAX_ATTACHMENT_COUNT} files at a time.`);
        return;
      }

      const selectedFiles = files.slice(0, remainingSlots);
      const attachmentDraftKey = draftKeyRef.current;
      setPreparingAttachments(true);
      setAttachmentError(files.length > remainingSlots ? 'Some files were skipped.' : null);

      try {
        const preparedInputs = await Promise.all(selectedFiles.map(fileToAttachmentInput));
        if (!allowAttachmentsRef.current || draftKeyRef.current !== attachmentDraftKey) return;
        const prepared = await window.mezair.chat.prepareAttachments(
          preparedInputs.map((item) => item.input),
        );
        if (!allowAttachmentsRef.current || draftKeyRef.current !== attachmentDraftKey) return;
        const previews = preparedInputs.reduce<Record<string, string>>((acc, item) => {
          if (item.previewDataUrl) acc[item.input.id!] = item.previewDataUrl;
          return acc;
        }, {});

        markDraftChanged();
        setAttachments((prev) => mergeAttachments(prev, prepared));
        setAttachmentPreviews((prev) => ({ ...prev, ...previews }));
      } catch (err) {
        setAttachmentError(err instanceof Error ? err.message : 'Failed to attach file.');
      } finally {
        setPreparingAttachments(false);
      }
    },
    [allowAttachments, attachments.length, disabled, markDraftChanged],
  );

  const handlePaste = useCallback(
    (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const files = extractClipboardFiles(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      void addFiles(files);
    },
    [addFiles],
  );

  const handleSelectAttachments = useCallback(async () => {
    if (disabled) return;
    if (!allowAttachments) {
      setAttachmentError('Files are not available in temporary chats.');
      return;
    }
    const remainingSlots = MAX_ATTACHMENT_COUNT - attachments.length;
    if (remainingSlots <= 0) {
      setAttachmentError(`Attach up to ${MAX_ATTACHMENT_COUNT} files at a time.`);
      return;
    }

    const attachmentDraftKey = draftKeyRef.current;
    setPreparingAttachments(true);
    setAttachmentError(null);
    try {
      const selected = await window.mezair.chat.selectAttachments();
      if (!allowAttachmentsRef.current || draftKeyRef.current !== attachmentDraftKey) return;
      markDraftChanged();
      setAttachments((prev) => mergeAttachments(prev, selected.slice(0, remainingSlots)));
      if (selected.length > remainingSlots) {
        setAttachmentError('Some files were skipped.');
      }
    } catch (err) {
      setAttachmentError(err instanceof Error ? err.message : 'Failed to attach file.');
    } finally {
      setPreparingAttachments(false);
    }
  }, [allowAttachments, attachments.length, disabled, markDraftChanged]);

  const removeAttachment = useCallback(
    (attachmentId: string) => {
      markDraftChanged();
      setAttachments((prev) => prev.filter((attachment) => attachment.id !== attachmentId));
      setAttachmentPreviews((prev) => {
        const next = { ...prev };
        delete next[attachmentId];
        return next;
      });
    },
    [markDraftChanged],
  );

  const handleSelectFileMention = useCallback(
    async (result: ChatFileMentionSearchResult) => {
      if (!allowAttachments || disabled || preparingAttachments || !fileMention) return;
      if (attachments.length >= MAX_ATTACHMENT_COUNT) {
        setAttachmentError(`Attach up to ${MAX_ATTACHMENT_COUNT} files at a time.`);
        return;
      }

      setPreparingAttachments(true);
      setAttachmentError(null);
      const attachmentDraftKey = draftKeyRef.current;
      try {
        const prepared = await window.mezair.chat.prepareAttachments([
          { name: result.name, path: result.path },
        ]);
        if (!allowAttachmentsRef.current || draftKeyRef.current !== attachmentDraftKey) return;
        markDraftChanged();
        setAttachments((prev) => mergeAttachments(prev, prepared));

        const insert = `@${buildFileMentionLabel(result, mentionRepoIds.length > 1)} `;
        const nextValue = `${value.slice(0, fileMention.start)}${insert}${value
          .slice(fileMention.end)
          .replace(/^\s+/, '')}`;
        const nextCaretPosition = fileMention.start + insert.length;

        setValue(nextValue);
        setFileMention(null);
        setFileMentionResults([]);
        setFileMentionError(null);
        setSlashCommand(null);
        setSkillMention(null);

        composerAutosize.schedule(() => {
          const textarea = textareaRef.current;
          if (!textarea) return;
          textarea.focus();
          textarea.setSelectionRange(nextCaretPosition, nextCaretPosition);
        });
      } catch (err) {
        setAttachmentError(err instanceof Error ? err.message : 'Failed to mention file.');
      } finally {
        setPreparingAttachments(false);
      }
    },
    [
      attachments.length,
      allowAttachments,
      composerAutosize,
      disabled,
      fileMention,
      mentionRepoIds.length,
      markDraftChanged,
      preparingAttachments,
      value,
    ],
  );

  const handleSelectSlashCommand = useCallback(
    (command: ChatSlashCommand) => {
      if (disabled || !slashCommand) return;

      const insert = command.insertText ?? `${command.command} `;
      const nextValue = `${value.slice(0, slashCommand.start)}${insert}${value
        .slice(slashCommand.end)
        .replace(/^\s+/, '')}`;
      const nextCaretPosition = slashCommand.start + insert.length;

      markDraftChanged();
      setValue(nextValue);
      setSlashCommand(null);

      composerAutosize.schedule(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.focus();
        textarea.setSelectionRange(nextCaretPosition, nextCaretPosition);
      });
    },
    [composerAutosize, disabled, markDraftChanged, slashCommand, value],
  );

  const handleSelectSkillMention = useCallback(
    (skill: CodexRegisteredSkill) => {
      if (disabled || !skillMention) return;

      const insert = `$${skill.name} `;
      const nextValue = `${value.slice(0, skillMention.start)}${insert}${value
        .slice(skillMention.end)
        .replace(/^\s+/, '')}`;
      const nextCaretPosition = skillMention.start + insert.length;

      markDraftChanged();
      setValue(nextValue);
      setSkillMention(null);
      setSkillMentionError(null);

      composerAutosize.schedule(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.focus();
        textarea.setSelectionRange(nextCaretPosition, nextCaretPosition);
      });
    },
    [composerAutosize, disabled, markDraftChanged, skillMention, value],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)) return;

    if (fileMention && fileMentionResults.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedFileMentionIndex(
          (prev) => getNextListboxIndex(e.key, prev, fileMentionResults.length) ?? prev,
        );
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedFileMentionIndex(
          (prev) => getNextListboxIndex(e.key, prev, fileMentionResults.length) ?? prev,
        );
        return;
      }
      if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        setSelectedFileMentionIndex(
          (prev) => getNextListboxIndex(e.key, prev, fileMentionResults.length) ?? prev,
        );
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        void handleSelectFileMention(fileMentionResults[selectedFileMentionIndex]);
        return;
      }
    }

    const slashCommandResults = getSlashCommandResults(slashCommands, slashCommand?.query ?? '');

    if (slashCommand && slashCommandResults.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        setSelectedSlashCommandIndex(
          (prev) => getNextListboxIndex(e.key, prev, slashCommandResults.length) ?? prev,
        );
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        handleSelectSlashCommand(slashCommandResults[selectedSlashCommandIndex]);
        return;
      }
    }

    const skillMentionResults = getSkillMentionResults(registeredSkills, skillMention?.query ?? '');

    if (skillMention && skillMentionResults.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        setSelectedSkillMentionIndex(
          (prev) => getNextListboxIndex(e.key, prev, skillMentionResults.length) ?? prev,
        );
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        handleSelectSkillMention(skillMentionResults[selectedSkillMentionIndex]);
        return;
      }
    }

    if ((fileMention || slashCommand || skillMention) && e.key === 'Escape') {
      e.preventDefault();
      setFileMention(null);
      setFileMentionResults([]);
      setFileMentionError(null);
      setSlashCommand(null);
      setSkillMention(null);
      setSkillMentionError(null);
      return;
    }

    const enterAction = resolveComposerEnter(
      {
        busy,
        key: e.key,
        shiftKey: e.shiftKey,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        isComposing: e.nativeEvent.isComposing,
        keyCode: e.nativeEvent.keyCode,
      },
      enterMode,
    );
    if (!enterAction) return;
    e.preventDefault();
    const option =
      enterAction === 'selected'
        ? selectedSendOption
        : (sendOptions.find((candidate) => candidate.id === enterAction) ?? selectedSendOption);
    if (option && !option.disabled) option.run();
  };

  const handleVoiceTranscript = useCallback(
    (text: string) => {
      if (text.trim()) {
        markDraftChanged();
        setValue((prev) => (prev ? `${prev} ${text}` : text));
        composerAutosize.schedule(() => textareaRef.current?.focus());
      }
    },
    [composerAutosize, markDraftChanged],
  );

  const handleQuickPrompt = useCallback(
    (prompt: string) => {
      markDraftChanged();
      setValue(prompt);
      setFileMention(null);
      setFileMentionResults([]);
      setSlashCommand(null);
      setSkillMention(null);
      composerAutosize.schedule(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.focus();
        textarea.setSelectionRange(prompt.length, prompt.length);
      });
    },
    [composerAutosize, markDraftChanged],
  );

  const handleDragEnter = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      if (!allowAttachments || disabled) return;
      setDragDepth((prev) => prev + 1);
    },
    [allowAttachments, disabled],
  );

  const handleDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = allowAttachments && !disabled ? 'copy' : 'none';
    },
    [allowAttachments, disabled],
  );

  const handleDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    setDragDepth((prev) => Math.max(0, prev - 1));
  }, []);

  const handleDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      setDragDepth(0);
      if (!allowAttachments) {
        setAttachmentError('Files are not available in temporary chats.');
        return;
      }
      if (disabled) return;
      void addFiles(Array.from(event.dataTransfer.files));
    },
    [addFiles, allowAttachments, disabled],
  );

  useEffect(() => {
    if (!disabled && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [disabled]);

  useEffect(() => {
    if (disabled || focusRequest === 0) return;
    textareaRef.current?.focus();
  }, [disabled, focusRequest]);

  useEffect(() => {
    composerAutosize.cancel();
    markDraftChanged();
    skipNextDraftSaveRef.current = true;
    skipNextAttachmentSaveRef.current = true;
    setCloudScope(undefined);
    const nextDraft = loadDraft(draftKey);
    setValue(nextDraft);
    valueRef.current = nextDraft;
    const nextAttachments = loadAttachmentDraft(draftKey);
    attachmentsRef.current = nextAttachments;
    setAttachments(nextAttachments);
    setAttachmentPreviews({});
    setAttachmentError(null);
    setStandardFeedback(null);
    setFollowUpFeedback(null);
    setUncertainFollowUps([]);
    setPendingFollowUpId(null);
    setPendingFollowUpIntent(null);
    setStandardSendPending(false);
    setSideQuestionPending(false);
    followUpPendingRef.current = null;
    uncertainFollowUpsRef.current = [];
    standardSendPendingRef.current = null;
    sideQuestionPendingRef.current = null;
    setFileMention(null);
    setFileMentionResults([]);
    setSlashCommand(null);
    setSkillMention(null);
  }, [composerAutosize, draftKey, markDraftChanged]);

  useEffect(() => {
    if (!prefill) {
      completedPrefillRef.current = null;
      prefillAppliedRef.current = null;
      return;
    }
    if (completedPrefillRef.current === prefill.id) return;
    if (!prefill.textApplied && prefillAppliedRef.current !== prefill.id) {
      prefillAppliedRef.current = prefill.id;
      markDraftChanged();
      setStandardFeedback(null);
      setValue((prev) => appendComposerPrefill(prev, prefill.text));
      onPrefillTextApplied?.(prefill.id);
    }
    if (!allowAttachments && prefill.attachments?.length) {
      setAttachmentError(
        'Choose a provider that supports attachments to finish restoring these files.',
      );
      return;
    }
    if (allowAttachments && prefill.attachments?.length) {
      const current = attachmentsRef.current;
      const next = mergeAttachments(current, prefill.attachments);
      const uniqueIncoming = prefill.attachments.filter(
        (attachment) =>
          !current.some(
            (item) => getAttachmentDedupKey(item) === getAttachmentDedupKey(attachment),
          ),
      );
      if (next.length < current.length + uniqueIncoming.length) {
        setAttachmentError(
          'Some recovered files are waiting. Remove an attachment to finish restoring them before sending.',
        );
      }
      if (next.length !== current.length) setAttachments(next);
      if (
        prefill.attachments.some(
          (item) =>
            !next.some((entry) => getAttachmentDedupKey(item) === getAttachmentDedupKey(entry)),
        )
      )
        return;
    }

    completedPrefillRef.current = prefill.id;
    setAttachmentError(null);
    onPrefillApplied?.(prefill.id);
    composerAutosize.schedule(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, [
    allowAttachments,
    attachments,
    composerAutosize,
    markDraftChanged,
    prefill,
    onPrefillApplied,
    onPrefillTextApplied,
  ]);

  useEffect(() => {
    if (allowAttachments) return;
    attachmentsRef.current = [];
    setAttachments([]);
    setAttachmentPreviews({});
    setFileMention(null);
  }, [allowAttachments]);

  useEffect(() => {
    if (!allowAttachments || disabled || !fileMention || mentionRepoIds.length === 0) {
      setFileMentionResults((current) => (current.length === 0 ? current : []));
      setFileMentionLoading(false);
      setFileMentionError(null);
      return;
    }

    let cancelled = false;
    setFileMentionLoading(true);
    setFileMentionError(null);

    const timer = window.setTimeout(() => {
      window.mezair.chat
        .searchFileMentions({
          repoIds: mentionRepoIds,
          query: fileMention.query,
          limit: FILE_MENTION_SEARCH_LIMIT,
        })
        .then((results) => {
          if (cancelled) return;
          setFileMentionResults(results);
          setSelectedFileMentionIndex(0);
        })
        .catch((err) => {
          if (cancelled) return;
          setFileMentionResults([]);
          setFileMentionError(err instanceof Error ? err.message : 'Failed to search files.');
        })
        .finally(() => {
          if (!cancelled) setFileMentionLoading(false);
        });
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [allowAttachments, disabled, fileMention, mentionRepoIds, mentionRepoKey]);

  useEffect(() => {
    setSelectedSlashCommandIndex(0);
  }, [slashCommand?.query]);

  useEffect(() => {
    setSelectedSkillMentionIndex(0);
  }, [skillMention?.query]);

  useEffect(() => {
    if (disabled || !skillMention || skillsLoaded) {
      if (!skillMention) setSkillMentionError(null);
      return;
    }

    let cancelled = false;
    setSkillMentionLoading(true);
    setSkillMentionError(null);

    window.mezair.codexRegistry
      .snapshot()
      .then((snapshot) => {
        if (cancelled) return;
        setRegisteredSkills(snapshot.skills);
        setSkillsLoaded(true);
      })
      .catch((err) => {
        if (cancelled) return;
        setRegisteredSkills([]);
        setSkillMentionError(err instanceof Error ? err.message : 'Failed to load skills.');
      })
      .finally(() => {
        if (!cancelled) setSkillMentionLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [disabled, skillMention, skillsLoaded]);

  useEffect(() => {
    if (skipNextDraftSaveRef.current) {
      skipNextDraftSaveRef.current = false;
      return;
    }
    saveDraft(draftKey, value);
  }, [draftKey, value]);

  useEffect(() => {
    if (skipNextAttachmentSaveRef.current) {
      skipNextAttachmentSaveRef.current = false;
      return;
    }
    saveAttachmentDraft(draftKey, attachments);
  }, [draftKey, attachments]);

  const hasContent = (value.trim().length > 0 || attachments.length > 0) && !sendBlocked;
  const canGuide = Boolean(followUpCapabilities?.guide && onFollowUp);
  const canQueue = Boolean(followUpCapabilities?.queue && onFollowUp);
  const followUpBlocked = uncertainFollowUps.some((submission) =>
    isCurrentComposerDraft(submission, currentDraftVersion()),
  );
  const followUpButtonDisabled =
    disabled || !hasContent || preparingAttachments || !!pendingFollowUpId || followUpBlocked;
  const sideQuestionButtonDisabled =
    disabled || !hasContent || preparingAttachments || sideQuestionPending;
  const canAskSideQuestion = Boolean(sideQuestionAvailable && onSideQuestion);
  const sideQuestionOption: ComposerSendOption = {
    id: 'side',
    label: 'Side question',
    shortLabel: 'Side question',
    description: 'Ask in a separate read-only chat. The main run continues.',
    icon: CircleHelp,
    disabled: sideQuestionButtonDisabled,
    pending: sideQuestionPending,
    ariaLabel: 'Ask a read-only side question',
    run: () => {
      void handleSideQuestion();
      if (!busy) setIdleSendChoice('send');
    },
  };
  const sendOptions: ComposerSendOption[] = busy
    ? [
        ...(canGuide
          ? [
              {
                id: 'guide',
                label: 'Guide current run',
                shortLabel: 'Guide',
                description: 'Send now. The agent adjusts the run it is working on.',
                icon: Send,
                disabled: followUpButtonDisabled,
                pending: pendingFollowUpId !== null && pendingFollowUpIntent === 'guide',
                ariaLabel: 'Guide the current run',
                run: () => void handleFollowUp('guide'),
              },
            ]
          : []),
        ...(canQueue
          ? [
              {
                id: 'queue',
                label: 'Queue next',
                shortLabel: 'Queue',
                description: 'Send when the current run finishes.',
                icon: ListChecks,
                disabled: followUpButtonDisabled,
                pending: pendingFollowUpId !== null && pendingFollowUpIntent === 'queue',
                ariaLabel: 'Queue for the next run',
                run: () => void handleFollowUp('queue'),
              },
            ]
          : []),
        ...(canAskSideQuestion ? [sideQuestionOption] : []),
      ]
    : [
        {
          id: 'send',
          label: 'Send',
          shortLabel: 'Send',
          description: 'Send to the agent.',
          icon: Send,
          disabled: disabled || !hasContent || preparingAttachments || standardSendPending,
          pending: standardSendPending,
          ariaLabel: 'Send message',
          run: () => void handleSend(),
        },
        ...(canAskSideQuestion ? [sideQuestionOption] : []),
      ];
  const selectedSendOption =
    sendOptions.find((option) => option.id === (busy ? busySendChoice : idleSendChoice)) ??
    sendOptions[0];
  // The preference chooses the initial action. An explicit change in this
  // composer overrides it until the user switches back. Preserve newline mode.
  const enterMode = composerEnterMode(busyEnterAction, selectedSendOption?.id);
  const keyboardHint =
    enterMode === 'side'
      ? 'Enter to ask a side question'
      : busyEnterHint(enterMode, canGuide, canQueue);
  const showQuickPrompts =
    !busy &&
    !disabled &&
    !hasContent &&
    quickPrompts.length > 0 &&
    !fileMention &&
    !slashCommand &&
    !skillMention;
  const showFileMentionMenu =
    !!fileMention &&
    mentionRepoIds.length > 0 &&
    !disabled &&
    (fileMentionLoading ||
      fileMentionError ||
      fileMentionResults.length > 0 ||
      !!fileMention.query);
  const slashCommandResults = getSlashCommandResults(slashCommands, slashCommand?.query ?? '');
  const showSlashCommandMenu =
    !!slashCommand &&
    !disabled &&
    slashCommands.length > 0 &&
    (slashCommandResults.length > 0 || !!slashCommand.query);
  const skillMentionResults = getSkillMentionResults(registeredSkills, skillMention?.query ?? '');
  const showSkillMentionMenu =
    !!skillMention &&
    !disabled &&
    (skillMentionLoading ||
      skillMentionError ||
      skillMentionResults.length > 0 ||
      !!skillMention.query);
  const selectedFileMentionResult = fileMentionResults[selectedFileMentionIndex];
  const selectedSlashCommandResult = slashCommandResults[selectedSlashCommandIndex];
  const selectedSkillMentionResult = skillMentionResults[selectedSkillMentionIndex];
  const activeMenuId = showFileMentionMenu
    ? FILE_MENTION_MENU_ID
    : showSlashCommandMenu
      ? SLASH_COMMAND_MENU_ID
      : showSkillMentionMenu
        ? SKILL_MENTION_MENU_ID
        : undefined;
  const activeDescendant = showFileMentionMenu
    ? selectedFileMentionResult
      ? buildFileMentionOptionId(selectedFileMentionResult)
      : undefined
    : showSlashCommandMenu
      ? selectedSlashCommandResult
        ? buildSlashCommandOptionId(selectedSlashCommandResult)
        : undefined
      : showSkillMentionMenu && selectedSkillMentionResult
        ? buildSkillMentionOptionId(selectedSkillMentionResult)
        : undefined;

  const runSettingsProps: RunSettingsProps = {
    model,
    modelProvider,
    executionStrategy,
    onExecutionStrategyChange,
    reasoningLevel,
    reasoningOptions,
    onReasoningChange,
    collaborationMode,
    onCollaborationModeChange,
    fastMode,
    fastModeAvailable,
    onFastModeChange,
  };
  const showRunSettings = hasRunSettings(runSettingsProps);
  const runSettingsDetail = getRunSettingsDetail(runSettingsProps);

  return (
    <ChatComposerFrame frameRef={composerWidthRef}>
      <ChatComposerSurface
        hasContent={hasContent}
        disabled={disabled && !busy}
        draggingFiles={draggingFiles}
        draggingIcon={<Paperclip size={14} className="text-accent" />}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {(attachments.length > 0 || attachmentError) && (
          <div className="border-b border-border-subtle px-3 py-2">
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {attachments.map((attachment) => (
                  <ComposerAttachmentChip
                    key={attachment.id}
                    attachment={attachment}
                    previewDataUrl={attachmentPreviews[attachment.id]}
                    onRemove={() => removeAttachment(attachment.id)}
                  />
                ))}
              </div>
            )}
            {attachmentError && (
              <p role="alert" className="mt-2 flex items-center gap-1.5 text-xs text-warning">
                <AlertCircle size={12} />
                {attachmentError}
              </p>
            )}
          </div>
        )}

        {showQuickPrompts && (
          <div className="flex gap-1 overflow-x-auto px-3 pt-2" aria-label="Conversation starters">
            {quickPrompts.slice(0, 4).map((quickPrompt) => (
              <button
                key={quickPrompt.id}
                type="button"
                onClick={() => handleQuickPrompt(quickPrompt.prompt)}
                className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                {quickPrompt.label}
              </button>
            ))}
          </div>
        )}

        {showFileMentionMenu && (
          <FileMentionMenu
            id={FILE_MENTION_MENU_ID}
            results={fileMentionResults}
            selectedIndex={selectedFileMentionIndex}
            loading={fileMentionLoading}
            error={fileMentionError}
            onSelect={(result) => void handleSelectFileMention(result)}
            onHighlight={setSelectedFileMentionIndex}
          />
        )}

        {showSlashCommandMenu && (
          <SlashCommandMenu
            id={SLASH_COMMAND_MENU_ID}
            results={slashCommandResults}
            selectedIndex={selectedSlashCommandIndex}
            onSelect={handleSelectSlashCommand}
            onHighlight={setSelectedSlashCommandIndex}
          />
        )}

        {showSkillMentionMenu && (
          <SkillMentionMenu
            id={SKILL_MENTION_MENU_ID}
            results={skillMentionResults}
            selectedIndex={selectedSkillMentionIndex}
            loading={skillMentionLoading}
            error={skillMentionError}
            onSelect={handleSelectSkillMention}
            onHighlight={setSelectedSkillMentionIndex}
          />
        )}

        <ChatComposerEditor
          inputRef={textareaRef}
          value={value}
          onChange={handleTextChange}
          onKeyDown={handleKeyDown}
          onClick={handleTextareaSelection}
          onSelect={handleTextareaSelection}
          onPaste={handlePaste}
          disabled={disabled}
          aria-label="Chat message"
          aria-describedby={
            voiceError
              ? 'chat-composer-keyboard-hint chat-composer-voice-error'
              : 'chat-composer-keyboard-hint'
          }
          aria-autocomplete="list"
          aria-expanded={Boolean(activeMenuId)}
          aria-controls={activeMenuId}
          aria-activedescendant={activeDescendant}
          placeholder={
            busy
              ? canGuide && canQueue
                ? 'Guide this run, or queue what comes next…'
                : canGuide
                  ? 'Write guidance for the current run...'
                  : canQueue
                    ? 'Write a message to queue for the next run...'
                    : 'Follow-up sending is unavailable for this session...'
              : disabled
                ? 'Chat is not ready yet...'
                : (messagePlaceholder ??
                  (!allowAttachments
                    ? 'Ask anything in this text-only temporary chat...'
                    : 'Ask anything…'))
          }
          rows={1}
        />

        <ChatComposerFooter>
          <div
            className={`flex min-w-0 max-w-full items-center gap-0.5 ${
              compactFooter ? 'flex-nowrap' : 'flex-wrap'
            }`}
          >
            {allowAttachments && (
              <button
                type="button"
                onClick={() => void handleSelectAttachments()}
                disabled={disabled || preparingAttachments}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors duration-150 hover:bg-bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/55 disabled:opacity-30"
                title={preparingAttachments ? 'Preparing attachments' : 'Attach files'}
                aria-label={preparingAttachments ? 'Preparing attachments' : 'Attach files'}
                aria-busy={preparingAttachments}
              >
                {preparingAttachments ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <Plus size={17} strokeWidth={1.75} />
                )}
              </button>
            )}

            {(onCodexModeChange || onAccessOptionSelect) && (
              <ChatAccessLevelChip
                value={codexMode}
                options={accessOptions}
                appliedMode={accessAppliedMode}
                requestedMode={accessRequestedMode}
                selectionError={accessSelectionError}
                onChange={onCodexModeChange}
                onSelectOption={onAccessOptionSelect}
                disabled={codexModeDisabled}
                compact={compactFooter}
              />
            )}

            {(leadingControls || contextControls) && (
              <div ref={contextMenuRef} className="relative min-w-0">
                <button
                  ref={contextTriggerRef}
                  type="button"
                  onClick={() => setContextMenuOpen((open) => !open)}
                  className={`flex h-8 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/55 ${compactFooter ? 'max-w-full' : 'max-w-48'}`}
                  aria-label={`Chat setup: ${setupSummary}`}
                  title="Choose an agent, destination and conversation context"
                  aria-haspopup="dialog"
                  aria-expanded={contextMenuOpen}
                  aria-controls={contextMenuOpen ? 'chat-context-menu' : undefined}
                >
                  <span className="truncate">{setupSummary}</span>
                  <ChevronDown
                    size={12}
                    className={`shrink-0 text-text-tertiary transition-transform ${contextMenuOpen ? 'rotate-180' : ''}`}
                  />
                </button>
                {contextMenuOpen && (
                  <div
                    id="chat-context-menu"
                    role="dialog"
                    aria-label="Conversation context"
                    className={`absolute bottom-full z-50 mb-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-bg-elevated p-3 shadow-lg ${compactFooter ? 'right-0' : 'left-0'}`}
                  >
                    <p className="mb-2 text-xs font-semibold text-text-primary">Chat setup</p>
                    {leadingControls && (
                      <div className="flex flex-wrap items-center gap-1">{leadingControls}</div>
                    )}
                    {contextControls && (
                      <div
                        className={leadingControls ? 'mt-3 border-t border-border-subtle pt-3' : ''}
                      >
                        <p className="mb-1.5 text-xs text-text-tertiary">
                          Repositories and documents
                        </p>
                        <div className="flex flex-wrap items-center gap-1">{contextControls}</div>
                      </div>
                    )}
                    {cloudWorkspaceId && (
                      <button
                        type="button"
                        className="mt-3 flex w-full items-center gap-2 border-t border-border-subtle pt-3 text-left text-xs text-text-secondary hover:text-text-primary"
                        aria-haspopup="dialog"
                        onClick={() => {
                          setContextMenuOpen(false);
                          contextTriggerRef.current?.focus();
                          setCloudScope({ workspaceId: cloudWorkspaceId, draftKey });
                        }}
                      >
                        <Cloud size={16} aria-hidden="true" />
                        <span className="flex-1">
                          <span className="block font-medium text-text-primary">
                            Provider cloud sessions
                          </span>
                          <span className="block leading-5">
                            Separate tasks billed by the provider
                          </span>
                        </span>
                        <ChevronRight size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div
            className={`ml-auto flex max-w-full min-w-0 items-center justify-end gap-1 ${
              compactFooter ? 'flex-nowrap' : 'flex-wrap'
            }`}
          >
            <div
              className={`flex min-w-0 items-center gap-0.5 ${compactFooter ? 'flex-1 flex-nowrap' : 'flex-wrap'}`}
            >
              {onModelChange ? (
                <ModelPicker
                  model={model}
                  provider={modelProvider}
                  options={modelOptions}
                  preferences={modelPickerPreferences}
                  reasoningEffort={reasoningLevel}
                  onChange={onModelChange}
                  variant="inline"
                  compact={compactFooter}
                  hideProvider={compactFooter}
                  triggerDetail={runSettingsDetail || undefined}
                  settings={
                    showRunSettings ? <RunSettingsFields {...runSettingsProps} /> : undefined
                  }
                  disabled={busy && !showRunSettings}
                  disabledReason="Stop the current run to change model or provider."
                  modelLockedReason={
                    busy && showRunSettings
                      ? 'Stop the current run to change model or provider.'
                      : undefined
                  }
                />
              ) : (
                showRunSettings && (
                  <RunSettingsDropdown {...runSettingsProps} compact={compactFooter} />
                )
              )}
            </div>

            <div className="ml-auto flex shrink-0 flex-nowrap items-center justify-end gap-1">
              {contextUsage && !veryCompactFooter && <ContextMeter usage={contextUsage} />}
              <VoiceInputButton
                onTranscript={(text) => {
                  setVoiceError(null);
                  handleVoiceTranscript(text);
                }}
                onError={setVoiceError}
                disabled={disabled}
              />
              {busy && <ComposerStopButton onStop={onStop} />}
              {busy && !canGuide && !canQueue && !canAskSideQuestion ? (
                hasContent && (
                  <span className="px-1 text-xs text-text-tertiary">
                    Follow-ups are unavailable for this session.
                  </span>
                )
              ) : (
                <ComposerSendControl
                  key={busy ? 'busy' : 'idle'}
                  options={sendOptions}
                  selectedId={busy ? busySendChoice : idleSendChoice}
                  onSelect={(id) =>
                    busy
                      ? setBusySendChoice(id as BusySendChoice)
                      : setIdleSendChoice(id as IdleSendChoice)
                  }
                  menuLabel={
                    busy ? 'More ways to send while the run continues' : 'More ways to send'
                  }
                />
              )}
            </div>
          </div>
        </ChatComposerFooter>

        {voiceError && (
          <p
            id="chat-composer-voice-error"
            role="alert"
            className="flex items-start gap-1.5 border-t border-border-subtle px-4 py-2 text-xs leading-5 text-error"
          >
            <AlertCircle size={13} className="mt-0.5 shrink-0" />
            {voiceError}
          </p>
        )}
        {(providerRestriction || buildModeRequired) && (
          <p role="status" className="border-t border-border-subtle px-4 py-2 text-xs text-warning">
            {providerRestriction ??
              `Select Build before sending a message with ${agentProviderLabel(modelProvider)}.`}
          </p>
        )}
        {standardFeedback && (
          <div
            role={standardFeedback.kind === 'error' ? 'alert' : 'status'}
            className={`border-t border-border-subtle px-4 py-2 text-xs leading-5 ${
              standardFeedback.kind === 'error' ? 'text-error' : 'text-text-secondary'
            }`}
          >
            {standardFeedback.message}
          </div>
        )}
        {followUpFeedback && (
          <div
            role={followUpFeedback.kind === 'success' ? 'status' : 'alert'}
            className={`flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-4 py-2 text-xs leading-5 ${
              followUpFeedback.kind === 'success' ? 'text-text-secondary' : 'text-error'
            }`}
          >
            <span className="min-w-0 flex-1">{followUpFeedback.message}</span>
          </div>
        )}
        {uncertainFollowUps.map((submission) => (
          <div
            key={submission.requestId}
            className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-4 py-2 text-xs leading-5 text-warning"
          >
            <span className="min-w-0 flex-1">
              An earlier follow-up has uncertain delivery. Retry will use the same message and
              request ID.
            </span>
            <button
              type="button"
              onClick={() => void handleFollowUp(submission.intent, submission)}
              disabled={disabled || !!pendingFollowUpId}
              className="shrink-0 rounded-md border border-border px-2 py-1 font-medium text-text-primary transition-colors hover:bg-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Retry same message
            </button>
          </div>
        ))}
      </ChatComposerSurface>

      {/* Enter-to-send is universal; only the busy meaning of Enter needs saying out loud. */}
      {busy && hasContent && selectedSendOption && (
        <p className="mt-1.5 px-4 text-right text-xs text-text-tertiary">{keyboardHint}</p>
      )}

      <p id="chat-composer-keyboard-hint" className="sr-only">
        {busy
          ? `While the agent is working: ${keyboardHint}. Shift plus Enter adds a line. Escape stops the run.`
          : 'Enter sends. Shift plus Enter adds a line.'}
        {mentionRepoIds.length > 0
          ? ' Type slash for commands, at for files, or dollar for skills.'
          : ' Type slash for commands or dollar for skills.'}
      </p>

      {/* CH8 — syntax hint under the composer on empty threads. */}
      {showSyntaxHint && (
        <div className="mt-1.5 flex items-center justify-between gap-2 px-1">
          <p className="text-xs text-text-tertiary">
            <span className="font-mono">/</span> commands
            {mentionRepoIds.length > 0 && (
              <>
                {' · '}
                <span className="font-mono">@</span> files
              </>
            )}
            {' · '}
            <span className="font-mono">$</span> skills
          </p>
          <div ref={syntaxHelpRef} className="relative">
            <button
              type="button"
              onClick={() => setSyntaxHelpOpen((open) => !open)}
              className="flex h-6 w-6 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              aria-label="Composer syntax help"
              aria-expanded={syntaxHelpOpen}
            >
              <CircleHelp size={13} />
            </button>
            {syntaxHelpOpen && (
              <div
                role="dialog"
                aria-label="Composer syntax"
                className="absolute bottom-full right-0 z-50 mb-2 w-72 rounded-xl border border-border bg-bg-elevated p-3 shadow-2xl ring-1 ring-overlay"
              >
                <p className="text-xs font-semibold text-text-primary">Composer shortcuts</p>
                <ul className="mt-2 space-y-2 text-xs leading-5 text-text-secondary">
                  <li>
                    <span className="font-mono text-text-primary">/</span> — quick commands like{' '}
                    <span className="font-mono">/new</span> or{' '}
                    <span className="font-mono">/plan</span>
                  </li>
                  {mentionRepoIds.length > 0 && (
                    <li>
                      <span className="font-mono text-text-primary">@</span> — mention files in the
                      selected repositories
                    </li>
                  )}
                  <li>
                    <span className="font-mono text-text-primary">$</span> — invoke a registered
                    skill
                  </li>
                  <li>
                    <span className="font-mono text-text-primary">Enter</span>{' '}
                    {busy ? `${keyboardHint};` : 'sends,'}{' '}
                    <span className="font-mono text-text-primary">Shift+Enter</span> adds a line
                  </li>
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
      {cloudWorkspaceId &&
        cloudScope?.workspaceId === cloudWorkspaceId &&
        draftKey === cloudScope.draftKey && (
          <ProviderCloudDialog
            workspaceId={cloudWorkspaceId}
            modelProvider={modelProvider}
            draft={value}
            exchange={cloudExchange}
            onClose={() => {
              setCloudScope(undefined);
              requestAnimationFrame(() => contextTriggerRef.current?.focus());
            }}
            appendReply={
              disabled
                ? undefined
                : (source, reply) => {
                    markDraftChanged();
                    const quote = reply
                      .trim()
                      .split('\n')
                      .map((line) => '> ' + line)
                      .join('\n');
                    setValue((previous) =>
                      appendComposerPrefill(previous, 'Reply from ' + source + '\n\n' + quote),
                    );
                    setCloudScope(undefined);
                    composerAutosize.schedule(() => textareaRef.current?.focus());
                  }
            }
          />
        )}
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {preparingAttachments ? 'Preparing attachments.' : ''}
      </p>
    </ChatComposerFrame>
  );
}

export const ChatInput = memo(ChatInputImpl);

function loadAttachmentDraft(draftKey: string | undefined): ChatAttachment[] {
  if (!draftKey) return [];
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(`${draftKey}:attachments`) ?? '[]',
    );
    return Array.isArray(parsed)
      ? parsed
          .filter(
            (item): item is ChatAttachment =>
              item &&
              typeof item.path === 'string' &&
              typeof item.id === 'string' &&
              typeof item.name === 'string' &&
              typeof item.mimeType === 'string' &&
              typeof item.size === 'number' &&
              (item.kind === 'file' || item.kind === 'image'),
          )
          .slice(0, MAX_ATTACHMENT_COUNT)
      : [];
  } catch {
    return [];
  }
}
function saveAttachmentDraft(draftKey: string | undefined, attachments: ChatAttachment[]): void {
  if (!draftKey) return;
  try {
    if (attachments.length)
      window.localStorage.setItem(`${draftKey}:attachments`, JSON.stringify(attachments));
    else window.localStorage.removeItem(`${draftKey}:attachments`);
  } catch {
    /* Keep the current in-memory draft when storage is unavailable. */
  }
}

function loadDraft(draftKey: string | undefined): string {
  if (!draftKey) return '';
  try {
    return window.localStorage.getItem(draftKey) ?? '';
  } catch {
    return '';
  }
}

function copyAttachments(attachments: ChatAttachment[]): ChatAttachment[] {
  return attachments.map((attachment) => ({ ...attachment }));
}

function saveDraft(draftKey: string | undefined, value: string): void {
  if (!draftKey) return;
  try {
    if (value.trim()) {
      window.localStorage.setItem(draftKey, value);
    } else {
      window.localStorage.removeItem(draftKey);
    }
  } catch {
    // Storage can be unavailable in restricted renderer contexts.
  }
}

function clearDraft(draftKey: string | undefined): void {
  if (!draftKey) return;
  try {
    window.localStorage.removeItem(draftKey);
    window.localStorage.removeItem(`${draftKey}:attachments`);
  } catch {
    // Storage can be unavailable in restricted renderer contexts.
  }
}

function ComposerAttachmentChip({
  attachment,
  previewDataUrl,
  onRemove,
}: {
  attachment: ChatAttachment;
  previewDataUrl?: string;
  onRemove: () => void;
}) {
  return (
    <div className="flex max-w-full items-center gap-2 rounded-lg border border-border-subtle bg-bg-tertiary/60 py-1 pl-1 pr-1.5">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-bg-secondary">
        {previewDataUrl ? (
          <img src={previewDataUrl} alt="" className="h-full w-full object-cover" />
        ) : attachment.kind === 'image' ? (
          <ImageIcon size={14} className="text-info" />
        ) : (
          <FileIcon size={14} className="text-text-tertiary" />
        )}
      </div>
      <div className="min-w-0">
        <p className="max-w-48 truncate text-xs font-medium text-text-primary">{attachment.name}</p>
        <p className="text-xs text-text-tertiary">{formatAttachmentBytes(attachment.size)}</p>
      </div>
      <button
        onClick={onRemove}
        className="ml-0.5 rounded-md p-1 text-text-tertiary transition-colors hover:bg-bg-secondary hover:text-text-primary"
        title="Remove attachment"
        aria-label={`Remove ${attachment.name}`}
      >
        <X size={12} />
      </button>
    </div>
  );
}

function FileMentionMenu({
  id,
  results,
  selectedIndex,
  loading,
  error,
  onSelect,
  onHighlight,
}: {
  id: string;
  results: ChatFileMentionSearchResult[];
  selectedIndex: number;
  loading: boolean;
  error: string | null;
  onSelect: (result: ChatFileMentionSearchResult) => void;
  onHighlight: (index: number) => void;
}) {
  return (
    <div
      id={id}
      className="absolute bottom-full left-3 right-3 z-50 mb-2 overflow-hidden rounded-xl border border-border bg-bg-elevated shadow-2xl ring-1 ring-overlay"
      role="listbox"
      aria-label="File mentions"
    >
      <div className="max-h-72 overflow-y-auto p-1.5">
        {loading && results.length === 0 ? (
          <div className="flex items-center gap-2 px-3 py-2.5 text-sm text-text-tertiary">
            <Loader2 size={14} className="animate-spin" />
            Searching files
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 px-3 py-2.5 text-sm text-warning">
            <AlertCircle size={14} />
            {error}
          </div>
        ) : results.length === 0 ? (
          <div className="px-3 py-2.5 text-sm text-text-tertiary">No matching files</div>
        ) : (
          results.map((result, index) => {
            const selected = index === selectedIndex;
            return (
              <button
                id={buildFileMentionOptionId(result)}
                key={`${result.repoId}:${result.relativePath}`}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => onHighlight(index)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  onSelect(result);
                }}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors ${
                  selected
                    ? 'bg-accent/15 text-text-primary'
                    : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary'
                }`}
              >
                <FileIcon size={15} className={selected ? 'text-accent' : 'text-text-tertiary'} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-xs text-text-primary">
                    {result.relativePath}
                  </p>
                  <p className="truncate text-xs text-text-tertiary">
                    {result.repoName} - {formatAttachmentBytes(result.size)}
                  </p>
                </div>
              </button>
            );
          })
        )}
      </div>
      {loading && results.length > 0 && (
        <div className="border-t border-border-subtle px-3 py-1.5 text-xs text-text-tertiary">
          Refreshing results
        </div>
      )}
    </div>
  );
}

function SlashCommandMenu({
  id,
  results,
  selectedIndex,
  onSelect,
  onHighlight,
}: {
  id: string;
  results: ChatSlashCommand[];
  selectedIndex: number;
  onSelect: (command: ChatSlashCommand) => void;
  onHighlight: (index: number) => void;
}) {
  return (
    <div
      id={id}
      className="absolute bottom-full left-3 right-3 z-50 mb-2 overflow-hidden rounded-xl border border-border bg-bg-elevated shadow-2xl ring-1 ring-overlay"
      role="listbox"
      aria-label="Slash commands"
    >
      <div className="max-h-72 overflow-y-auto p-1.5">
        {results.length === 0 ? (
          <div className="px-3 py-2.5 text-sm text-text-tertiary">No matching commands</div>
        ) : (
          results.map((command, index) => {
            const selected = index === selectedIndex;
            return (
              <button
                id={buildSlashCommandOptionId(command)}
                key={command.id}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => onHighlight(index)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  onSelect(command);
                }}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors ${
                  selected
                    ? 'bg-accent/15 text-text-primary'
                    : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary'
                }`}
              >
                <ListChecks size={15} className={selected ? 'text-accent' : 'text-text-tertiary'} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-xs text-text-primary">{command.command}</p>
                  <p className="truncate text-xs text-text-tertiary">
                    {command.label} - {command.description}
                  </p>
                </div>
                <ChevronRight size={14} className="text-text-muted" />
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

function SkillMentionMenu({
  id,
  results,
  selectedIndex,
  loading,
  error,
  onSelect,
  onHighlight,
}: {
  id: string;
  results: CodexRegisteredSkill[];
  selectedIndex: number;
  loading: boolean;
  error: string | null;
  onSelect: (skill: CodexRegisteredSkill) => void;
  onHighlight: (index: number) => void;
}) {
  return (
    <div
      id={id}
      className="absolute bottom-full left-3 right-3 z-50 mb-2 overflow-hidden rounded-xl border border-border bg-bg-elevated shadow-2xl ring-1 ring-overlay"
      role="listbox"
      aria-label="Skill mentions"
    >
      <div className="max-h-72 overflow-y-auto p-1.5">
        {loading && results.length === 0 ? (
          <div className="flex items-center gap-2 px-3 py-2.5 text-sm text-text-tertiary">
            <Loader2 size={14} className="animate-spin" />
            Loading skills
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 px-3 py-2.5 text-sm text-warning">
            <AlertCircle size={14} />
            {error}
          </div>
        ) : results.length === 0 ? (
          <div className="px-3 py-2.5 text-sm text-text-tertiary">No matching skills</div>
        ) : (
          results.map((skill, index) => {
            const selected = index === selectedIndex;
            return (
              <button
                id={buildSkillMentionOptionId(skill)}
                key={skill.id}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => onHighlight(index)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  onSelect(skill);
                }}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors ${
                  selected
                    ? 'bg-accent/15 text-text-primary'
                    : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary'
                }`}
              >
                <Sparkles size={15} className={selected ? 'text-accent' : 'text-text-tertiary'} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-xs text-text-primary">${skill.name}</p>
                  <p className="truncate text-xs text-text-tertiary">
                    {scopeLabel(skill.scope)}
                    {skill.description ? ` - ${skill.description}` : ''}
                  </p>
                </div>
              </button>
            );
          })
        )}
      </div>
      {loading && results.length > 0 && (
        <div className="border-t border-border-subtle px-3 py-1.5 text-xs text-text-tertiary">
          Refreshing skills
        </div>
      )}
    </div>
  );
}

function extractClipboardFiles(dataTransfer: DataTransfer): File[] {
  const files = Array.from(dataTransfer.files);
  if (files.length > 0) return files;

  return Array.from(dataTransfer.items)
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
}

async function fileToAttachmentInput(file: File): Promise<{
  input: ChatAttachmentInput;
  previewDataUrl?: string;
}> {
  if (file.size > MAX_RENDERER_ATTACHMENT_BYTES) {
    throw new Error(`${file.name || 'Attachment'} is larger than 25 MB.`);
  }

  const id = generateAttachmentId();
  const filePath = getElectronFilePath(file);
  const name = file.name || defaultAttachmentName(file, id);
  const input: ChatAttachmentInput = {
    id,
    name,
    mimeType: file.type,
    size: file.size,
  };

  if (filePath) {
    return { input: { ...input, path: filePath } };
  }

  const dataUrl = await readFileAsDataUrl(file);
  return {
    input: { ...input, dataUrl },
    previewDataUrl: isImageFile(file) ? dataUrl : undefined,
  };
}

function getElectronFilePath(file: File): string | undefined {
  const candidate = (file as File & { path?: unknown }).path;
  return typeof candidate === 'string' && candidate.trim() ? candidate : undefined;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
        return;
      }
      reject(new Error('Failed to read attachment.'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read attachment.'));
    reader.readAsDataURL(file);
  });
}

function defaultAttachmentName(file: File, id: string): string {
  const extension = extensionForMime(file.type);
  return `${file.type.startsWith('image/') ? 'pasted-image' : 'pasted-file'}-${id}${extension}`;
}

function extensionForMime(mimeType: string): string {
  switch (mimeType) {
    case 'image/jpeg':
      return '.jpg';
    case 'image/png':
      return '.png';
    case 'image/gif':
      return '.gif';
    case 'image/webp':
      return '.webp';
    case 'text/plain':
      return '.txt';
    default:
      return '';
  }
}

function isImageFile(file: File): boolean {
  return file.type.startsWith('image/');
}

function mergeAttachments(
  currentAttachments: ChatAttachment[],
  nextAttachments: ChatAttachment[],
): ChatAttachment[] {
  const seen = new Set(currentAttachments.map(getAttachmentDedupKey));
  return [
    ...currentAttachments,
    ...nextAttachments.filter((attachment) => {
      const key = getAttachmentDedupKey(attachment);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  ].slice(0, MAX_ATTACHMENT_COUNT);
}

function getAttachmentDedupKey(attachment: ChatAttachment): string {
  return attachment.path || attachment.id;
}

function generateAttachmentId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `${kilobytes.toFixed(1)} KB`;
  return `${(kilobytes / 1024).toFixed(1)} MB`;
}

function findActiveFileMention(
  value: string,
  selectionStart: number | null,
): ActiveFileMention | null {
  if (selectionStart === null) return null;

  const beforeCaret = value.slice(0, selectionStart);
  const match = beforeCaret.match(/(^|\s)@([^\s@]*)$/);
  if (!match) return null;

  const query = match[2] ?? '';
  return {
    start: beforeCaret.length - query.length - 1,
    end: selectionStart,
    query,
  };
}

export function findActiveSlashCommand(
  value: string,
  selectionStart: number | null,
): ActiveTextTrigger | null {
  if (selectionStart === null) return null;

  const beforeCaret = value.slice(0, selectionStart);
  const match = beforeCaret.match(/^\/([^\s/]*)$/);
  if (!match) return null;

  return {
    start: 0,
    end: selectionStart,
    query: match[1] ?? '',
  };
}

export function findActiveSkillMention(
  value: string,
  selectionStart: number | null,
): ActiveTextTrigger | null {
  if (selectionStart === null) return null;

  const beforeCaret = value.slice(0, selectionStart);
  const match = beforeCaret.match(/(^|\s)\$([^\s$]*)$/);
  if (!match) return null;

  const query = match[2] ?? '';
  return {
    start: beforeCaret.length - query.length - 1,
    end: selectionStart,
    query,
  };
}

function buildFileMentionLabel(
  result: ChatFileMentionSearchResult,
  includeRepoName: boolean,
): string {
  return includeRepoName ? `${result.repoName}/${result.relativePath}` : result.relativePath;
}

export function getSlashCommandResults(
  commands: ChatSlashCommand[],
  query: string,
  limit = 8,
): ChatSlashCommand[] {
  const normalizedQuery = query.toLowerCase();
  return commands
    .filter((command) => {
      if (!normalizedQuery) return true;
      return [command.command, command.label, command.description]
        .join(' ')
        .toLowerCase()
        .includes(normalizedQuery);
    })
    .slice(0, limit);
}

export function getSkillMentionResults(
  skills: CodexRegisteredSkill[],
  query: string,
  limit = 12,
): CodexRegisteredSkill[] {
  const normalizedQuery = query.toLowerCase();
  return skills
    .filter((skill) => {
      if (!normalizedQuery) return true;
      return [skill.name, skill.description, skill.scope, skill.source]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(normalizedQuery);
    })
    .slice(0, limit);
}

/**
 * The visible send choice takes precedence over the initial busy preference.
 * Newline mode is explicit and always requires a modifier to send.
 */
export function composerEnterMode(
  preference: ChatBusyEnterAction,
  selected?: string,
): ChatBusyEnterAction | 'side' {
  if (preference === 'newline') return preference;
  return selected === 'queue' || selected === 'guide' || selected === 'side'
    ? selected
    : preference;
}

export function resolveComposerEnter(
  event: ChatComposerKeyEvent,
  busyEnterAction: ChatBusyEnterAction | 'side',
): 'selected' | 'guide' | 'queue' | null {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229)
    return null;
  const modified = event.metaKey === true || event.ctrlKey === true;
  if (!event.busy || busyEnterAction === 'side') return 'selected';
  if (busyEnterAction === 'newline') return modified ? 'selected' : null;
  const primary = busyEnterAction;
  const secondary = primary === 'guide' ? 'queue' : 'guide';
  return modified ? secondary : primary;
}

/** Visible and spoken keyboard hint for a busy composer. */
export function busyEnterHint(
  busyEnterAction: ChatBusyEnterAction,
  canGuide: boolean,
  canQueue: boolean,
): string {
  if (busyEnterAction === 'newline') return `Enter adds a line · ${SEND_SHORTCUT} sends`;
  const label = (mode: 'guide' | 'queue') => (mode === 'guide' ? 'guide now' : 'queue next');
  const primary = busyEnterAction;
  const secondary = primary === 'guide' ? 'queue' : 'guide';
  const available = (mode: 'guide' | 'queue') => (mode === 'guide' ? canGuide : canQueue);
  if (!available(primary) && available(secondary)) return `Enter to ${label(secondary)}`;
  return available(secondary)
    ? `Enter to ${label(primary)} · ${SEND_SHORTCUT} to ${label(secondary)}`
    : `Enter to ${label(primary)}`;
}

export function shouldSendChatMessageFromKey(event: ChatComposerKeyEvent): boolean {
  return (
    event.key === 'Enter' &&
    !event.shiftKey &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    (!event.busy || event.metaKey === true || event.ctrlKey === true)
  );
}

export function buildFileMentionOptionId(result: ChatFileMentionSearchResult): string {
  return `chat-file-mention-option-${slugForDomId(result.repoId)}-${slugForDomId(
    result.relativePath,
  )}`;
}

export function buildSlashCommandOptionId(command: ChatSlashCommand): string {
  return `chat-slash-command-option-${slugForDomId(command.id)}`;
}

export function buildSkillMentionOptionId(skill: CodexRegisteredSkill): string {
  return `chat-skill-mention-option-${slugForDomId(skill.id)}`;
}

function scopeLabel(scope: CodexRegisteredSkill['scope']): string {
  switch (scope) {
    case 'codex-global':
      return 'Global skill';
    case 'codex-system':
      return 'System skill';
    case 'user-agents':
      return 'User skill';
    case 'project':
      return 'Project skill';
    case 'plugin':
      return 'Plugin skill';
    default:
      return 'Skill';
  }
}

const RUN_SETTINGS_MENU_ID = 'chat-run-settings-menu';

const REASONING_DESCRIPTIONS: Record<ReasoningEffort, string> = {
  none: 'Fastest; no extended reasoning',
  minimal: 'Very light reasoning for trivial tasks',
  low: 'Light reasoning, quick responses',
  medium: 'Balanced default for everyday work',
  high: 'Deeper reasoning for complex tasks',
  xhigh: 'Extra high reasoning for difficult tradeoffs',
  max: 'Maximum single-agent depth for hard problems',
  ultra: 'Subagent-backed effort for splittable work',
  persistent: 'Keep working on long-running tasks',
};

function formatReasoningLabel(level: ReasoningEffort): string {
  if (level === 'xhigh') return 'Extra high';
  return `${level.charAt(0).toUpperCase()}${level.slice(1)}`;
}

/** Cursor encodes effort in its model ids: `gpt-5-high` or `gpt-5.6-sol[reasoning=medium]`. */
export function getCursorModelReasoningEffort(model: string): ReasoningEffort | undefined {
  const bracketed = /\[reasoning=([a-z]+)\]$/.exec(model)?.[1];
  return REASONING_EFFORTS.find((level) =>
    bracketed ? level === bracketed : model.endsWith(`-${level}`),
  );
}

/**
 * Reasoning for agent-client providers. Mezair sends none of them a separate
 * reasoning setting: Cursor and Devin run at whatever level the selected model
 * id carries, and Claude Code sessions load the user's Claude Code settings.
 */
const ACP_REASONING: Record<
  AcpAgentProvider,
  { fromModelId: boolean; fallback: string; hint: string }
> = {
  cursor: {
    fromModelId: true,
    fallback: 'Set by the Grok Build model',
    hint: 'Grok Build model IDs include their reasoning level where supported.',
  },
  devin: {
    fromModelId: true,
    fallback: 'Set by the Devin model',
    hint: 'Mezair does not send Devin a reasoning setting. The selected Devin model decides.',
  },
  claude: {
    fromModelId: false,
    fallback: 'Claude Code settings',
    hint: 'Mezair does not set reasoning for Claude Code. Your Claude Code settings decide how much it thinks.',
  },
  muse: {
    fromModelId: false,
    fallback: 'Muse Code settings',
    hint: 'Select a specific Muse model to choose from its supported reasoning levels.',
  },
  agy: {
    fromModelId: false,
    fallback: 'Antigravity CLI settings',
    hint: 'Antigravity chooses the reasoning level through its local CLI settings.',
  },
};

/** The effort an agent-client model runs at, when its id states one. */
export function getAcpModelReasoningEffort(
  provider: AcpAgentProvider,
  model: string,
): ReasoningEffort | undefined {
  return ACP_REASONING[provider].fromModelId ? getCursorModelReasoningEffort(model) : undefined;
}

/** Value and help text for the run settings' Reasoning row on an agent-client provider. */
export function getAcpReasoningSummary(
  provider: AcpAgentProvider,
  model: string,
): { value: string; hint: string } {
  const copy = ACP_REASONING[provider];
  const effort = getAcpModelReasoningEffort(provider, model);
  return { value: effort ? formatReasoningLabel(effort) : copy.fallback, hint: copy.hint };
}

export function getCompactModelLabel(
  model: string,
  label: string,
  provider: AgentProvider,
): string {
  if (!isAcpAgentProvider(provider)) return label;
  if (provider === 'agy') return 'Antigravity default';
  if (provider === 'muse') return model === 'auto' ? 'Muse default' : label;
  if (model === 'auto')
    return provider === 'claude'
      ? 'Claude default'
      : provider === 'devin'
        ? 'Devin auto'
        : 'Grok Build auto';

  const compact = label
    .replace(/\s+\([^)]*\)$/, '')
    .replace(/\s+1M(?:\s+Thinking)?(?:\s+\S+)?$/i, '');
  const reasoning = getAcpModelReasoningEffort(provider, model);
  if (!reasoning) return compact.trim();
  return compact.replace(new RegExp(`\\s+${reasoning}$`, 'i'), '').trim();
}

export function getRunSettingsLabel(
  modelLabel: string,
  collaborationMode: 'default' | 'plan',
  reasoningLevel?: ReasoningEffort,
): string {
  return [
    collaborationMode === 'plan' ? 'Plan' : 'Build',
    modelLabel,
    reasoningLevel ? formatReasoningLabel(reasoningLevel) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

interface RunSettingsProps {
  model: string;
  modelProvider: AgentProvider;
  executionStrategy: ExecutionStrategy;
  onExecutionStrategyChange?: (strategy: ExecutionStrategy) => void;
  reasoningLevel: ReasoningEffort;
  reasoningOptions?: ReasoningEffort[];
  onReasoningChange?: (level: ReasoningEffort) => void;
  collaborationMode: 'default' | 'plan';
  onCollaborationModeChange?: (mode: 'default' | 'plan') => void;
  fastMode: boolean;
  fastModeAvailable: boolean;
  onFastModeChange?: (enabled: boolean) => void;
}

/** The reasoning effort the current model actually runs at, if it has one. */
function resolveRunEffort(
  model: string,
  modelProvider: AgentProvider,
  reasoningLevel: ReasoningEffort,
  reasoningOptions: ReasoningEffort[],
): ReasoningEffort | undefined {
  if (isAcpAgentProvider(modelProvider) && modelProvider !== 'muse')
    return getAcpModelReasoningEffort(modelProvider, model);
  return reasoningOptions.includes(reasoningLevel) ? reasoningLevel : undefined;
}

/**
 * Short trailing detail for the combined model chip. Build is the default mode
 * and is not named; ACP model labels already carry their reasoning level.
 */
export function getRunSettingsDetail({
  model,
  modelProvider,
  reasoningLevel,
  reasoningOptions = CODEX_REASONING_EFFORTS,
  collaborationMode,
  fastMode,
  fastModeAvailable,
}: Pick<
  RunSettingsProps,
  | 'model'
  | 'modelProvider'
  | 'reasoningLevel'
  | 'reasoningOptions'
  | 'collaborationMode'
  | 'fastMode'
  | 'fastModeAvailable'
>): string {
  const effort =
    isAcpAgentProvider(modelProvider) && modelProvider !== 'muse'
      ? undefined
      : resolveRunEffort(model, modelProvider, reasoningLevel, reasoningOptions);
  return [
    collaborationMode === 'plan' ? 'Plan' : null,
    effort ? formatReasoningLabel(effort) : null,
    fastMode && fastModeAvailable ? 'Fast' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function hasRunSettings(
  props: Pick<
    RunSettingsProps,
    | 'onExecutionStrategyChange'
    | 'onReasoningChange'
    | 'onCollaborationModeChange'
    | 'onFastModeChange'
  >,
): boolean {
  return Boolean(
    props.onExecutionStrategyChange ||
    props.onReasoningChange ||
    props.onCollaborationModeChange ||
    props.onFastModeChange,
  );
}

/** A small heading over one group of run options. */
function OptionGroupLabel({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div id={id} className="px-2 pb-1 text-xs font-medium text-text-tertiary">
      {children}
    </div>
  );
}

/**
 * One run setting as a short list of choices, like a menu: the current one is ticked.
 * Arrow keys move between choices (radio semantics); descriptions are tooltips.
 */
function OptionList<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ id: T; label: string; description?: string }>;
  onChange: (value: T) => void;
}) {
  const labelId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const move = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const index = options.findIndex((option) => option.id === value);
    const next =
      options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length];
    onChange(next.id);
    window.requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLButtonElement>(`[data-option="${next.id}"]`)?.focus(),
    );
  };
  return (
    <div>
      <OptionGroupLabel id={labelId}>{label}</OptionGroupLabel>
      <div
        ref={listRef}
        role="radiogroup"
        aria-labelledby={labelId}
        onKeyDown={move}
        className="flex flex-col gap-px"
      >
        {options.map((option) => {
          const checked = option.id === value;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={checked}
              data-option={option.id}
              tabIndex={checked ? 0 : -1}
              title={option.description}
              onClick={() => onChange(option.id)}
              className={`flex h-7 items-center gap-2 rounded-md px-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                checked
                  ? 'bg-bg-hover font-medium text-text-primary'
                  : 'text-text-secondary hover:bg-bg-hover/60 hover:text-text-primary'
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {checked && <Check size={13} className="shrink-0 text-accent" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Mode, reasoning, subagents and fast mode, as a column of short choice lists. */
function RunSettingsFields({
  model,
  modelProvider,
  executionStrategy,
  onExecutionStrategyChange,
  reasoningLevel,
  reasoningOptions = CODEX_REASONING_EFFORTS,
  onReasoningChange,
  collaborationMode,
  onCollaborationModeChange,
  fastMode,
  fastModeAvailable,
  onFastModeChange,
}: RunSettingsProps) {
  const reasoningLabelId = useId();
  const acpReasoning =
    isAcpAgentProvider(modelProvider) &&
    (modelProvider !== 'muse' || model === 'auto' || !reasoningOptions.length)
      ? getAcpReasoningSummary(modelProvider, model)
      : null;
  const segment = (active: boolean, tone: 'neutral' | 'info' = 'neutral') =>
    `flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/55 ${
      active
        ? tone === 'info'
          ? 'bg-info/12 text-info'
          : 'bg-bg-elevated text-text-primary shadow-sm'
        : 'text-text-tertiary hover:text-text-primary'
    }`;

  return (
    <div className="flex flex-col gap-3">
      {onCollaborationModeChange && (
        <div
          className="grid grid-cols-2 gap-0.5 rounded-lg bg-text-primary/[0.06] p-0.5"
          role="group"
          aria-label="Collaboration mode"
        >
          <button
            type="button"
            onClick={() => onCollaborationModeChange('default')}
            className={segment(collaborationMode === 'default')}
            aria-pressed={collaborationMode === 'default'}
          >
            <Hammer size={12} />
            Build
          </button>
          <button
            type="button"
            onClick={() => onCollaborationModeChange('plan')}
            className={segment(collaborationMode === 'plan', 'info')}
            aria-pressed={collaborationMode === 'plan'}
            disabled={isDesktopChatOnlyProvider(modelProvider)}
            title={
              isDesktopChatOnlyProvider(modelProvider)
                ? `Plan is unavailable with ${agentProviderLabel(modelProvider)}.`
                : undefined
            }
          >
            <ListChecks size={12} />
            Plan
          </button>
        </div>
      )}

      {acpReasoning ? (
        <div title={acpReasoning.hint}>
          <OptionGroupLabel id={reasoningLabelId}>Reasoning</OptionGroupLabel>
          <p aria-labelledby={reasoningLabelId} className="px-2 text-xs text-text-secondary">
            {acpReasoning.value}
          </p>
        </div>
      ) : (
        onReasoningChange &&
        reasoningOptions.length > 0 && (
          <OptionList
            label="Reasoning"
            value={reasoningLevel}
            onChange={onReasoningChange}
            options={reasoningOptions.map((effort) => ({
              id: effort,
              label: formatReasoningLabel(effort),
              description: REASONING_DESCRIPTIONS[effort],
            }))}
          />
        )
      )}

      {onExecutionStrategyChange && (
        <OptionList
          label="Subagents"
          value={executionStrategy}
          onChange={onExecutionStrategyChange}
          options={EXECUTION_STRATEGIES}
        />
      )}

      {/* Hide fast mode where the model can't use it, unless it is still on and needs turning off. */}
      {onFastModeChange && (fastModeAvailable || fastMode) && (
        <button
          type="button"
          role="switch"
          aria-checked={fastMode}
          onClick={() => onFastModeChange(!fastMode)}
          disabled={!fastModeAvailable && !fastMode}
          title="Use the provider's faster service tier."
          className={`flex h-7 items-center gap-2 rounded-md px-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
            fastMode
              ? 'text-warning'
              : 'text-text-secondary hover:bg-bg-hover/60 hover:text-text-primary'
          }`}
        >
          <Zap size={12} fill={fastMode ? 'currentColor' : 'none'} aria-hidden="true" />
          <span className="flex-1">Fast mode</span>
          <span
            aria-hidden="true"
            className={`relative h-3.5 w-6 rounded-full transition-colors ${fastMode ? 'bg-warning' : 'bg-text-primary/15'}`}
          >
            <span
              className={`absolute top-0.5 h-2.5 w-2.5 rounded-full bg-bg-elevated transition-[left] ${fastMode ? 'left-3' : 'left-0.5'}`}
            />
          </span>
        </button>
      )}
    </div>
  );
}

/**
 * Standalone run settings, used only when the model cannot be changed here
 * (for example a remote run target). Otherwise the fields live in the model panel.
 */
function RunSettingsDropdown({ compact, ...props }: RunSettingsProps & { compact: boolean }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  const effort = resolveRunEffort(
    props.model,
    props.modelProvider,
    props.reasoningLevel,
    props.reasoningOptions ?? CODEX_REASONING_EFFORTS,
  );
  const label = [
    props.collaborationMode === 'plan' ? 'Plan' : 'Build',
    effort ? formatReasoningLabel(effort) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const accessibleSummary = [
    getRunSettingsLabel(`${props.modelProvider} · ${props.model}`, props.collaborationMode, effort),
    `Execution strategy: ${props.executionStrategy}`,
    props.fastModeAvailable ? `Fast mode ${props.fastMode ? 'on' : 'off'}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div
      ref={containerRef}
      className={`${compact ? 'static' : 'relative'} min-w-0`}
      onKeyDown={handleKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((current) => !current)}
        className={`flex h-8 min-w-0 items-center gap-1.5 rounded-full text-xs font-medium text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/55 ${
          compact ? 'w-8 shrink-0 justify-center px-0' : 'max-w-64 px-2.5'
        }`}
        title={`Run settings: ${accessibleSummary}`}
        aria-label={`Run settings: ${accessibleSummary}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? RUN_SETTINGS_MENU_ID : undefined}
      >
        <SlidersHorizontal size={14} strokeWidth={1.75} className="shrink-0 text-text-tertiary" />
        {!compact && <span className="truncate">{label}</span>}
        {!compact && (
          <ChevronDown
            size={12}
            className={`shrink-0 text-text-tertiary transition-transform ${open ? 'rotate-180' : ''}`}
          />
        )}
      </button>

      {open && (
        <div
          id={RUN_SETTINGS_MENU_ID}
          className={`absolute bottom-full right-0 z-50 mb-2 max-h-[min(38rem,calc(100vh-8rem))] w-80 overflow-y-auto rounded-xl border border-border bg-bg-elevated p-3 shadow-lg ring-1 ring-overlay ${compact ? 'max-w-full' : ''}`}
          role="dialog"
          aria-label="Run settings"
        >
          <RunSettingsFields {...props} />
        </div>
      )}
    </div>
  );
}
