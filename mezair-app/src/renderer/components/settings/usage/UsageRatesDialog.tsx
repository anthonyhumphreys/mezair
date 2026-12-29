import { useState } from 'react';
import type { DojoPrice } from '../../../../shared/dojo-types';
import type { UsageRow } from '../../../../shared/usage';
import { Button, Dialog } from '../../ui';
import { formatCount, providerLabel } from './usage-model';

interface RateTarget {
  provider: string;
  model: string;
  tokens: number;
}

/** Models with tokens but no reported cost, plus any that already have a saved rate. */
export function rateTargets(rows: UsageRow[], prices: DojoPrice[]): RateTarget[] {
  const targets = new Map<string, RateTarget>();
  const add = (provider: string, model: string, tokens: number) => {
    const key = `${provider}\n${model}`;
    const target = targets.get(key) ?? { provider, model, tokens: 0 };
    target.tokens += tokens;
    targets.set(key, target);
  };
  for (const price of prices) add(price.provider, price.model, 0);
  for (const row of rows)
    if (row.model && row.unpricedTokens) add(row.provider, row.model, row.unpricedTokens);
  return [...targets.values()].sort((a, b) => b.tokens - a.tokens);
}

const FIELDS = [
  ['input', 'Input'],
  ['cachedInput', 'Cached input'],
  ['output', 'Output'],
] as const;

function RateRow({
  target,
  price,
  onSaved,
}: {
  target: RateTarget;
  price?: DojoPrice;
  onSaved: () => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => ({
    input: price ? String(price.input) : '',
    cachedInput: price ? String(price.cachedInput) : '',
    output: price ? String(price.output) : '',
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const values = FIELDS.map(([key]) => (draft[key].trim() ? Number(draft[key]) : NaN));
  const valid = values.every((value) => Number.isFinite(value) && value >= 0);
  const changed = !price || FIELDS.some(([key], index) => price[key] !== values[index]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await window.mezair.dojo.savePrice({
        provider: target.provider,
        model: target.model,
        input: values[0],
        cachedInput: values[1],
        output: values[2],
      });
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save these rates.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="border-b border-border-subtle py-3 last:border-0"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && changed) void save();
      }}
    >
      <p className="text-sm text-text-primary">
        {target.model}{' '}
        <span className="text-xs text-text-tertiary">
          {providerLabel(target.provider)}
          {target.tokens ? ` · ${formatCount(target.tokens)} tokens without a cost` : ''}
        </span>
      </p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        {FIELDS.map(([key, label]) => (
          <label key={key} className="min-w-24 flex-1 text-xs text-text-secondary">
            {label}
            <input
              type="number"
              min={0}
              step="any"
              value={draft[key]}
              onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
              className="mt-1 h-8 w-full rounded-md border border-border bg-bg-primary px-2 text-sm tabular-nums text-text-primary focus:border-accent focus:outline-none"
            />
          </label>
        ))}
        <Button type="submit" size="sm" variant="secondary" disabled={!valid || !changed || saving}>
          {saving ? 'Saving…' : price && !changed ? 'Saved' : 'Save'}
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-error">
          {error}
        </p>
      )}
    </form>
  );
}

export function UsageRatesDialog({
  open,
  onClose,
  rows,
  prices,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  rows: UsageRow[];
  prices: DojoPrice[];
  onSaved: () => Promise<void>;
}) {
  const targets = rateTargets(rows, prices);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="xl"
      title="Rates for cost estimates"
      description="US dollars per million tokens. Used only when a provider doesn't report a cost. On a subscription, this shows what the same work would cost at these rates, not what you pay."
    >
      <div className="max-h-[55vh] overflow-y-auto pr-1">
        {targets.length ? (
          targets.map((target) => (
            <RateRow
              key={`${target.provider}:${target.model}`}
              target={target}
              price={prices.find(
                (price) => price.provider === target.provider && price.model === target.model,
              )}
              onSaved={onSaved}
            />
          ))
        ) : (
          <p className="text-sm text-text-secondary">Every recorded model already has a cost.</p>
        )}
      </div>
    </Dialog>
  );
}
