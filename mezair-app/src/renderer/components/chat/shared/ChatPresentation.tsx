import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  ReactNode,
  Ref,
  TextareaHTMLAttributes,
} from 'react';

export interface ChatComposerFrameProps {
  children: ReactNode;
  frameRef?: Ref<HTMLDivElement>;
  className?: string;
}

/** The shared width and padding around desktop and browser composers. */
export function ChatComposerFrame({ children, frameRef, className = '' }: ChatComposerFrameProps) {
  return (
    <div
      className={`chat-composer-frame bg-transparent px-3 pb-3 pt-2 xl:px-5 xl:pb-4 xl:pt-3 ${className}`}
    >
      <div ref={frameRef} className="mx-auto w-full max-w-[1040px]">
        {children}
      </div>
    </div>
  );
}

export interface ChatComposerSurfaceProps {
  children: ReactNode;
  hasContent?: boolean;
  disabled?: boolean;
  draggingFiles?: boolean;
  draggingIcon?: ReactNode;
  onDragEnter?: HTMLAttributes<HTMLDivElement>['onDragEnter'];
  onDragOver?: HTMLAttributes<HTMLDivElement>['onDragOver'];
  onDragLeave?: HTMLAttributes<HTMLDivElement>['onDragLeave'];
  onDrop?: HTMLAttributes<HTMLDivElement>['onDrop'];
  className?: string;
}

/** AI Elements Prompt Input composition. Each client owns submission and access. */
export function ChatComposerSurface({
  children,
  hasContent = false,
  disabled = false,
  draggingFiles = false,
  draggingIcon,
  onDragEnter,
  onDragOver,
  onDragLeave,
  onDrop,
  className = '',
}: ChatComposerSurfaceProps) {
  return (
    <div
      role="group"
      aria-label="Message composer"
      className={`chat-composer-surface relative rounded-[26px] border ${
        disabled ? 'is-disabled' : ''
      } ${
        draggingFiles
          ? 'is-dragging border-accent'
          : hasContent
            ? 'border-border'
            : 'border-border-subtle'
      } ${className}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {draggingFiles && (
        <div className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-[18px] border border-dashed border-accent bg-bg-primary/80 backdrop-blur-sm">
          <div className="flex items-center gap-2 rounded-full border border-accent/30 bg-accent/10 px-4 py-2 text-sm font-medium text-text-primary">
            {draggingIcon}
            Drop files to attach
          </div>
        </div>
      )}
      {children}
    </div>
  );
}

export interface ChatComposerEditorProps extends Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'className' | 'style' | 'ref'
> {
  inputRef?: Ref<HTMLTextAreaElement>;
  className?: string;
  style?: TextareaHTMLAttributes<HTMLTextAreaElement>['style'];
}

/** A textarea with the spacing and typography used by the desktop chat composer. */
export function ChatComposerEditor({
  inputRef,
  className = '',
  style,
  ...textareaProps
}: ChatComposerEditorProps) {
  return (
    <textarea
      {...textareaProps}
      ref={inputRef}
      className={`chat-composer-textarea block w-full resize-none bg-transparent px-5 pb-3 pt-[18px] text-base leading-[26px] text-text-primary placeholder:text-text-tertiary focus:outline-none disabled:opacity-50 ${className}`}
      style={{ maxHeight: '200px', minHeight: '76px', ...style }}
    />
  );
}

export interface ChatComposerFooterProps {
  children: ReactNode;
  className?: string;
}

/** Shared footer spacing; callers provide their own controls and behavior. */
export function ChatComposerFooter({ children, className = '' }: ChatComposerFooterProps) {
  return (
    <div
      className={`flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-2.5 pb-2.5 pt-1 ${className}`}
    >
      {children}
    </div>
  );
}

export interface ChatMessageRowProps extends HTMLAttributes<HTMLDivElement> {
  align: 'start' | 'end';
}

/** Shared outer framing for user, assistant, and browser chat messages. */
export function ChatMessageRow({ align, className = '', ...props }: ChatMessageRowProps) {
  return (
    <div
      {...props}
      className={`message-bubble group flex ${align === 'end' ? 'justify-end' : 'justify-start'} ${className}`.trim()}
    />
  );
}

export type ChatAssistantMessageHeaderProps = HTMLAttributes<HTMLDivElement>;

/** Header spacing and type treatment for assistant messages. */
export function ChatAssistantMessageHeader({
  className = '',
  ...props
}: ChatAssistantMessageHeaderProps) {
  return (
    <div
      {...props}
      className={`mb-1.5 flex items-center gap-2 px-1 text-xs font-medium text-text-tertiary ${className}`.trim()}
    />
  );
}

export type ChatAssistantMessageBodyProps = HTMLAttributes<HTMLDivElement>;

/** Width, wrapping, and typography for assistant response content. */
export function ChatAssistantMessageBody({
  className = '',
  ...props
}: ChatAssistantMessageBodyProps) {
  return (
    <div
      {...props}
      className={`w-full min-w-0 break-words px-1 text-[15px] leading-[1.65] text-text-primary ${className}`.trim()}
    />
  );
}

export type ChatAssistantMessageFrameProps = HTMLAttributes<HTMLDivElement>;

/** The full-width content column inside an assistant message row. */
export function ChatAssistantMessageFrame({
  className = '',
  ...props
}: ChatAssistantMessageFrameProps) {
  return <div {...props} className={`relative w-full ${className}`.trim()} />;
}

export type ChatAssistantMessageActionsProps = HTMLAttributes<HTMLDivElement>;

/** Positions copy/branch/regenerate actions below an assistant response. */
export function ChatAssistantMessageActions({
  className = '',
  ...props
}: ChatAssistantMessageActionsProps) {
  return <div {...props} className={`message-actions left-0 ${className}`.trim()} />;
}

export type ChatUserMessageFrameProps = HTMLAttributes<HTMLDivElement>;

/** The right-aligned width constraint inside a user message row. */
export function ChatUserMessageFrame({ className = '', ...props }: ChatUserMessageFrameProps) {
  return (
    <div
      {...props}
      className={`relative w-fit min-w-0 max-w-[min(92%,72ch)] ${className}`.trim()}
    />
  );
}

export type ChatUserMessageHeaderProps = HTMLAttributes<HTMLParagraphElement>;

/** Right-aligned speaker and delivery metadata treatment for user messages. */
export function ChatUserMessageHeader({ className = '', ...props }: ChatUserMessageHeaderProps) {
  return (
    <p
      {...props}
      className={`mb-1.5 flex items-center justify-end gap-1.5 text-right text-xs font-medium text-text-tertiary ${className}`.trim()}
    />
  );
}

export interface ChatUserMessageSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  collapsible?: boolean;
}

/** Border, fill, and padding around the user’s submitted message. */
export function ChatUserMessageSurface({
  collapsible = false,
  className = '',
  ...props
}: ChatUserMessageSurfaceProps) {
  return (
    <div
      {...props}
      className={`chat-request-card overflow-hidden rounded-[20px] rounded-br-lg border px-4 py-3 text-[15px] leading-relaxed text-text-primary transition-colors ${
        collapsible
          ? 'border-border-subtle bg-bg-secondary/45 hover:border-border'
          : 'border-border bg-bg-secondary/70 hover:border-accent/30'
      } ${className}`.trim()}
    />
  );
}

export type ChatUserMessageActionsProps = HTMLAttributes<HTMLDivElement>;

/** Positions copy/edit/branch actions below a user message. */
export function ChatUserMessageActions({ className = '', ...props }: ChatUserMessageActionsProps) {
  return <div {...props} className={`message-actions right-0 ${className}`.trim()} />;
}

export type ChatEmptyStateFrameProps = HTMLAttributes<HTMLDivElement>;

/** Centers empty conversation content using the desktop chat dimensions. */
export function ChatEmptyStateFrame({ className = '', ...props }: ChatEmptyStateFrameProps) {
  return (
    <div
      {...props}
      className={`flex h-full w-full items-center justify-center px-4 py-10 ${className}`.trim()}
    />
  );
}

export const CHAT_PROMPT_SUGGESTION_BUTTON_CLASS =
  'rounded-full border border-border-subtle px-3 py-2 text-sm font-medium text-text-secondary transition-colors duration-150 hover:bg-bg-tertiary hover:text-text-primary focus-visible:bg-bg-tertiary focus-visible:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60';

/** Desktop suggestion chip styling, with normal button props for injected actions. */
export function ChatPromptSuggestionButton({
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...props} className={`${CHAT_PROMPT_SUGGESTION_BUTTON_CLASS} ${className}`.trim()} />
  );
}

export interface ChatThreadItemFrameProps extends HTMLAttributes<HTMLDivElement> {
  active?: boolean;
}

/** Shared selected and hover states for a chat thread in the rail. */
export function ChatThreadItemFrame({
  active = false,
  className = '',
  ...props
}: ChatThreadItemFrameProps) {
  return (
    <div
      {...props}
      className={`group relative flex min-w-0 rounded-lg transition-colors ${
        active ? 'bg-accent/10' : 'hover:bg-bg-tertiary/55'
      } ${className}`.trim()}
    />
  );
}

export interface ChatThreadItemButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  compact?: boolean;
}

/** Shared hit target and focus treatment for a thread row. */
export function ChatThreadItemButton({
  compact = false,
  className = '',
  ...props
}: ChatThreadItemButtonProps) {
  return (
    <button
      {...props}
      className={`flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50 ${
        compact ? 'px-2.5 py-2' : 'px-2.5 py-2.5'
      } ${className}`.trim()}
    />
  );
}

export interface ChatPromptSuggestion {
  label: string;
  prompt: string;
}

/** The inspectable part of a Tool or Confirmation. Never collapse the command
 * into its rationale. Providers retain ownership of the decision buttons. */
export function ChatRequestEvidence({
  action,
  reason,
  parameters,
}: {
  action?: string;
  reason?: string;
  parameters?: Record<string, unknown>;
}) {
  return (
    <>
      {action && (
        <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-bg-primary p-3 font-mono text-xs leading-5 text-text-secondary">
          {action}
        </pre>
      )}
      {parameters && (
        <details className="mt-2 text-xs text-text-secondary">
          <summary className="cursor-pointer">Full request parameters</summary>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-bg-primary p-3">
            {JSON.stringify(parameters, null, 2)}
          </pre>
        </details>
      )}
      {reason && <p className="mt-1 text-xs leading-5 text-text-secondary">{reason}</p>}
    </>
  );
}
