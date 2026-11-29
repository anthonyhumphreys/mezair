import { useEffect, useRef } from 'react';
import { Check } from 'lucide-react';
import type { ModelPickerPreset } from '../../../shared/model-picker';
import type { AgentProvider, ReasoningEffort } from '../../../shared/types';
import type { ChatModelOption } from '../../utils/chat-model-options';
import {
  findActiveModelPreset,
  getPresetUnavailableReason,
  MODEL_PROVIDER_LABELS,
} from '../../utils/model-picker';

/** One action per saved preset; individual model and run controls live in Advanced. */
export function ModelPresetList({
  presets,
  options,
  provider,
  model,
  reasoningEffort,
  onSelect,
}: {
  presets: ModelPickerPreset[];
  options: ChatModelOption[];
  provider: AgentProvider;
  model: string;
  reasoningEffort: ReasoningEffort;
  onSelect: (preset: ModelPickerPreset) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const active = findActiveModelPreset(presets, provider, model, reasoningEffort, options);
  const unavailable = presets.map((preset) => getPresetUnavailableReason(preset, options));
  const tabStop =
    active >= 0 && !unavailable[active] ? active : unavailable.findIndex((item) => !item);

  useEffect(() => {
    const dialog = listRef.current?.closest('[role="dialog"]');
    if (dialog && !dialog.contains(document.activeElement)) {
      const target =
        listRef.current?.querySelector<HTMLButtonElement>('[tabindex="0"]') ??
        dialog.querySelector<HTMLButtonElement>('button:not([disabled])');
      target?.focus();
    }
  }, []);

  return (
    <div className="min-h-0 overflow-y-auto overscroll-contain p-1.5">
      <div
        ref={listRef}
        role="menu"
        aria-label="Model presets"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          const choices = [
            ...(listRef.current?.querySelectorAll<HTMLButtonElement>(
              'button:not([aria-disabled="true"])',
            ) ?? []),
          ];
          if (!choices.length) return;
          const index = choices.indexOf(document.activeElement as HTMLButtonElement);
          let next: number;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            next = (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
          } else if (event.key === 'Home') next = 0;
          else if (event.key === 'End') next = choices.length - 1;
          else return;
          event.preventDefault();
          choices[next]?.focus();
        }}
      >
        {presets.map((preset, index) => {
          const reason = unavailable[index];
          const selected = active === index && !reason;
          const option = options.find(
            (item) => item.provider === preset.provider && item.id === preset.model,
          );
          const effort =
            preset.reasoningEffort ??
            (option?.supportedReasoningEfforts.length ? option.defaultReasoningEffort : undefined);
          const effortLabel =
            effort === 'xhigh'
              ? 'Extra high'
              : effort
                ? effort.charAt(0).toUpperCase() + effort.slice(1)
                : undefined;
          return (
            <button
              key={preset.id}
              type="button"
              role="menuitemradio"
              aria-checked={selected}
              aria-disabled={Boolean(reason)}
              aria-label={`${option?.label ?? preset.model}, ${MODEL_PROVIDER_LABELS[preset.provider]}${effort ? `, ${effort} reasoning` : ''}`}
              tabIndex={index === tabStop ? 0 : -1}
              title={
                reason ??
                [
                  MODEL_PROVIDER_LABELS[preset.provider],
                  option?.label ?? preset.model,
                  preset.reasoningEffort,
                ]
                  .filter(Boolean)
                  .join(' · ')
              }
              onClick={() => {
                if (!reason) onSelect(preset);
              }}
              className={`flex min-h-10 w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${reason ? 'cursor-not-allowed text-text-tertiary' : 'text-text-primary hover:bg-bg-hover'} ${selected ? 'bg-bg-hover font-medium' : ''}`}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate">{option?.label ?? preset.model}</span>
                <span className="mt-0.5 block truncate text-xs font-normal text-text-secondary">
                  {MODEL_PROVIDER_LABELS[preset.provider]}
                  {effortLabel ? ` · ${effortLabel}` : ''}
                </span>
                {reason && <span className="mt-0.5 block text-xs text-warning">{reason}</span>}
              </span>
              {selected && <Check size={14} className="shrink-0 text-accent" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      {!presets.length ? (
        <p className="px-3 py-4 text-sm text-text-secondary" role="status">
          No presets available. Use Advanced to choose a model or configure presets.
        </p>
      ) : active < 0 ? (
        <p className="px-3 pb-2 pt-1 text-xs text-text-secondary" role="status">
          Using a custom selection.
        </p>
      ) : null}
    </div>
  );
}
