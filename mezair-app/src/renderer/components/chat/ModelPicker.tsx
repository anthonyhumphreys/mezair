import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Lock, Settings2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  DEFAULT_MODEL_PICKER_PREFERENCES,
  type ModelPickerPreferences,
  type ModelPickerPreset,
} from '../../../shared/model-picker';
import type { AgentProvider, ReasoningEffort } from '../../../shared/types';
import type { ChatModelOption } from '../../utils/chat-model-options';
import { createModelPickerPresets, MODEL_PROVIDER_LABELS } from '../../utils/model-picker';
import { ModelSearchList } from './ModelSearchList';
import { ModelPresetList } from './ModelPresetList';
import { ModelPresetSlider } from './ModelPresetSlider';
import { SegmentedControl } from '../ui/SegmentedControl';

type PickerView = 'simple' | 'advanced';
const VIEW_STORAGE_KEY = 'mezair:model-picker-view';
const PICKER_VIEWS = [
  { value: 'simple' as const, label: 'Simple' },
  { value: 'advanced' as const, label: 'Advanced' },
];

function readPickerView(): PickerView {
  try {
    return window.localStorage.getItem(VIEW_STORAGE_KEY) === 'advanced' ? 'advanced' : 'simple';
  } catch {
    return 'simple';
  }
}

export function ModelPicker({
  model,
  provider,
  options,
  preferences = DEFAULT_MODEL_PICKER_PREFERENCES,
  reasoningEffort = 'medium',
  onChange,
  placement = 'top',
  settingsLink = true,
  fullWidth = false,
  variant = 'default',
  compact = false,
  hideProvider = false,
  disabled = false,
  disabledReason,
  triggerDetail,
  settings,
  modelLockedReason,
}: {
  model: string;
  provider: AgentProvider;
  options: ChatModelOption[];
  preferences?: ModelPickerPreferences;
  reasoningEffort?: ReasoningEffort;
  onChange: (model: string, provider: AgentProvider, reasoningEffort?: ReasoningEffort) => void;
  placement?: 'top' | 'bottom';
  settingsLink?: boolean;
  fullWidth?: boolean;
  /** Inline treatment for compact toolbars; the default preserves existing callers. */
  variant?: 'default' | 'inline';
  compact?: boolean;
  hideProvider?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  /** Short run detail shown after the model name, e.g. "High" or "Plan · High". */
  triggerDetail?: string;
  /** Extra run settings rendered under the model list in the same panel. */
  settings?: ReactNode;
  /**
   * When set, the panel still opens (for `settings`) but model selection is
   * replaced by this explanation. Use instead of `disabled` when settings stay editable.
   */
  modelLockedReason?: string;
}) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(readPickerView);
  const [position, setPosition] = useState<CSSProperties>({});
  // Run settings sit in their own column beside the models when the window has room for it.
  const [sideBySide, setSideBySide] = useState(false);
  const selected = options.find((option) => option.provider === provider && option.id === model);
  const presets = preferences.presets.length
    ? preferences.presets
    : createModelPickerPresets(options, provider, model, preferences.style);
  // Embedded model fields stay focused on selection; the composer offers both views.
  const switchable = settingsLink || Boolean(settings);
  const advanced = !switchable || view === 'advanced';
  const showSettings = Boolean(settings) && (advanced || Boolean(modelLockedReason));
  const menuOpen = open && !disabled;

  useLayoutEffect(() => {
    if (disabled && open) {
      setOpen(false);
      triggerRef.current?.focus();
    }
  }, [disabled, open]);

  const close = (restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const selectPreset = (preset: ModelPickerPreset) => {
    const option = options.find(
      (item) => item.provider === preset.provider && item.id === preset.model,
    );
    onChange(
      preset.model,
      preset.provider,
      preset.reasoningEffort ?? option?.defaultReasoningEffort,
    );
  };

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const reposition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const wide = showSettings && !modelLockedReason && window.innerWidth >= 720;
      setSideBySide(wide);
      const width = Math.min(
        wide ? 560 : advanced || modelLockedReason ? 400 : 280,
        window.innerWidth - 24,
      );
      const above = rect.top - 20;
      const below = window.innerHeight - rect.bottom - 20;
      const top =
        placement === 'top' ? above >= 260 || above > below : below < 260 && above > below;
      setPosition({
        width,
        left: Math.max(
          12,
          Math.min(fullWidth ? rect.left : rect.right - width, window.innerWidth - width - 12),
        ),
        ...(top ? { bottom: window.innerHeight - rect.top + 8 } : { top: rect.bottom + 8 }),
        maxHeight: Math.max(120, top ? above : below),
      });
    };
    reposition();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [menuOpen, fullWidth, placement, showSettings, modelLockedReason, advanced]);

  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => {
      if (
        !panelRef.current?.contains(event.target as Node) &&
        !triggerRef.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    if (modelLockedReason) {
      // The model search unmounts when a run starts. Keep keyboard users in the
      // replacement settings panel so Tab and Escape continue to work.
      panelRef.current
        ?.querySelector<HTMLElement>('button:not([disabled]), select:not([disabled]), a[href]')
        ?.focus();
    } else if (!panelRef.current?.contains(document.activeElement)) {
      // Empty or unavailable simple choices still need a keyboard path to Advanced.
      panelRef.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
    }
    return () => document.removeEventListener('pointerdown', outside);
  }, [menuOpen, modelLockedReason]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`${settings ? 'Model and run settings' : 'Choose model'}: ${MODEL_PROVIDER_LABELS[provider]}, ${selected?.label ?? model}${triggerDetail ? `, ${triggerDetail}` : ''}${disabled && disabledReason ? `. ${disabledReason}` : ''}`}
        aria-expanded={menuOpen}
        aria-haspopup="dialog"
        aria-controls={menuOpen ? id : undefined}
        aria-disabled={disabled}
        title={
          disabled && disabledReason
            ? disabledReason
            : [MODEL_PROVIDER_LABELS[provider], selected?.label ?? model, triggerDetail]
                .filter(Boolean)
                .join(' · ')
        }
        onClick={() => {
          if (disabled) return;
          setOpen(!open);
        }}
        className={`flex min-w-0 items-center gap-2 text-left text-xs text-text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent aria-disabled:cursor-not-allowed aria-disabled:opacity-60 ${
          variant === 'inline'
            ? `h-8 min-w-0 gap-1.5 rounded-full px-2.5 font-medium text-text-secondary hover:bg-bg-hover hover:text-text-primary ${compact ? 'max-w-full' : 'max-w-60'}`
            : `rounded-lg border border-border-subtle bg-bg-secondary px-2.5 hover:border-border hover:bg-bg-hover ${fullWidth ? 'min-h-10 w-full' : 'h-8 max-w-64'}`
        }`}
      >
        {!hideProvider && (
          <>
            <span className="shrink-0 font-normal text-text-tertiary">
              {MODEL_PROVIDER_LABELS[provider].replace(' CLI', '')}
            </span>
          </>
        )}
        <span className="min-w-0 flex-1 truncate">
          {selected?.label ?? (model || 'Choose model')}
          {triggerDetail && (
            <span className="font-normal text-text-tertiary"> · {triggerDetail}</span>
          )}
        </span>
        <ChevronDown size={12} className="shrink-0 text-text-tertiary" />
      </button>
      {menuOpen &&
        createPortal(
          <div
            ref={panelRef}
            id={id}
            role="dialog"
            aria-label={settings ? 'Model and run settings' : 'Choose model'}
            style={position}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                // Keep Escape from reaching parent overlays even while an IME
                // is composing. In that case leave the model picker open.
                event.stopPropagation();
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                close();
                return;
              }
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            }}
            onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
                setOpen(false);
            }}
            className="fixed z-[100] flex flex-col overflow-hidden rounded-xl border border-border bg-bg-elevated text-text-primary shadow-lg"
          >
            {switchable && !modelLockedReason && (
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-subtle px-3 py-2">
                <span className="text-sm font-medium">Model</span>
                <SegmentedControl
                  label="Model picker view"
                  value={view}
                  options={PICKER_VIEWS}
                  onChange={(next) => {
                    setView(next);
                    try {
                      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
                    } catch {
                      // View selection still works when local storage is unavailable.
                    }
                  }}
                />
              </div>
            )}
            {modelLockedReason ? (
              <p className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-4 py-3 text-xs text-text-secondary">
                <Lock size={13} className="shrink-0 text-text-tertiary" aria-hidden="true" />
                <span>
                  <span className="font-medium text-text-primary">
                    {MODEL_PROVIDER_LABELS[provider]} · {selected?.label ?? model}
                  </span>
                  <span className="block text-text-tertiary">{modelLockedReason}</span>
                </span>
              </p>
            ) : !advanced ? (
              preferences.style === 'slider' ? (
                <div className="min-h-0 overflow-y-auto">
                  <ModelPresetSlider
                    presets={presets}
                    options={options}
                    provider={provider}
                    model={model}
                    reasoningEffort={reasoningEffort}
                    onSelect={selectPreset}
                  />
                </div>
              ) : (
                <ModelPresetList
                  presets={presets}
                  options={options}
                  provider={provider}
                  model={model}
                  reasoningEffort={reasoningEffort}
                  onSelect={(preset) => {
                    selectPreset(preset);
                    close();
                  }}
                />
              )
            ) : (
              <div
                className={`flex min-h-0 ${sideBySide ? 'h-[21rem] flex-row' : 'max-h-[26rem] flex-col'}`}
              >
                <ModelSearchList
                  options={options}
                  provider={provider}
                  model={model}
                  onSelect={(option) => {
                    onChange(option.id, option.provider);
                    close();
                  }}
                />
                {showSettings && sideBySide && (
                  <div
                    role="group"
                    aria-label="Run settings"
                    className="w-48 shrink-0 overflow-y-auto overscroll-contain border-l border-border-subtle p-2.5"
                  >
                    {settings}
                  </div>
                )}
              </div>
            )}
            {showSettings && (modelLockedReason || !sideBySide) && (
              <div className="max-h-72 shrink-0 overflow-y-auto border-t border-border-subtle p-3">
                {settings}
              </div>
            )}
            {settingsLink && (advanced || modelLockedReason) && (
              <Link
                to="/settings/providers#model-picker"
                onClick={() => close(false)}
                className="flex shrink-0 items-center gap-2 border-t border-border-subtle px-4 py-2.5 text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              >
                <Settings2 size={13} /> Configure model picker
              </Link>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
