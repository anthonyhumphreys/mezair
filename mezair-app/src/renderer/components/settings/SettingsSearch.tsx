import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search, X } from 'lucide-react';
import { cx } from '../ui';
import { searchSettings, type SettingsSearchResult } from './settings-search';

export function SettingsSearch({ onSelect }: { onSelect: (result: SettingsSearchResult) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const results = useMemo(() => searchSettings(query), [query]);
  const open = query.trim().length > 0;
  const shortcut = navigator.platform.includes('Mac') ? '⌘F' : 'Ctrl+F';

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);

  useEffect(() => {
    // Only scroll the results. The settings being searched may be half-way down a long page.
    const container = list.current;
    const selected = container?.children[index] as HTMLElement | undefined;
    if (!container || !selected) return;
    if (selected.offsetTop < container.scrollTop) container.scrollTop = selected.offsetTop;
    const bottom = selected.offsetTop + selected.offsetHeight;
    if (bottom > container.scrollTop + container.clientHeight) {
      container.scrollTop = bottom - container.clientHeight;
    }
  }, [index, results]);

  const changeQuery = (value: string) => {
    setQuery(value);
    setIndex(0);
  };
  const choose = (result: SettingsSearchResult) => {
    changeQuery('');
    onSelect(result);
  };

  return (
    <div
      className="relative order-last w-full @min-[54rem]:order-none @min-[54rem]:min-w-56 @min-[54rem]:max-w-md @min-[54rem]:flex-1"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) changeQuery('');
      }}
    >
      <Search
        size={15}
        aria-hidden="true"
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary"
      />
      <input
        ref={input}
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={results[index] ? `${listId}-${index}` : undefined}
        aria-keyshortcuts="Meta+f Control+f"
        aria-label="Search settings"
        placeholder="Search settings"
        title={`Search settings (${shortcut})`}
        value={query}
        onChange={(event) => changeQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || !query) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            changeQuery('');
          } else if (event.key === 'Enter' && results[index]) {
            event.preventDefault();
            choose(results[index]);
          } else if (results.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            const delta = event.key === 'ArrowDown' ? 1 : -1;
            setIndex((current) => (current + delta + results.length) % results.length);
          }
        }}
        className="h-9 w-full rounded-lg border border-border bg-bg-secondary pl-9 pr-16 text-sm text-text-primary placeholder:text-text-tertiary hover:border-text-tertiary focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
      />
      {query ? (
        <button
          type="button"
          aria-label="Clear settings search"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            changeQuery('');
            input.current?.focus();
          }}
          className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-text-secondary hover:bg-bg-tertiary hover:text-text-primary"
        >
          <X size={15} aria-hidden="true" />
        </button>
      ) : (
        <kbd
          aria-hidden="true"
          className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-border px-1.5 font-sans text-xs text-text-tertiary"
        >
          {shortcut}
        </kbd>
      )}
      {open && (
        <div className="absolute inset-x-0 top-full mt-2 rounded-lg border border-border bg-bg-secondary p-1.5 shadow-lg">
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label="Settings search results"
            className="relative max-h-[min(45vh,22rem)] overflow-y-auto overscroll-contain"
          >
            {results.map(({ category, panel, field }, i) => {
              const Icon = category.icon;
              const label = field?.label ?? panel?.title ?? category.label;
              const detail = field
                ? `${category.label} · ${panel?.title}`
                : label === category.label
                  ? (panel?.description ?? category.description)
                  : category.label;
              return (
                <button
                  key={`${category.id}:${panel?.id ?? ''}:${field?.key ?? ''}`}
                  type="button"
                  role="option"
                  id={`${listId}-${i}`}
                  tabIndex={-1}
                  aria-selected={i === index}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(results[i])}
                  className={cx(
                    'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left',
                    i === index ? 'bg-accent/10' : 'hover:bg-bg-tertiary',
                  )}
                >
                  <Icon size={16} aria-hidden="true" className="shrink-0 text-text-secondary" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-text-primary">{label}</span>
                    <span className="block text-xs text-text-secondary">{detail}</span>
                  </span>
                  {i === index && (
                    <CornerDownLeft size={14} aria-hidden="true" className="shrink-0 text-accent" />
                  )}
                </button>
              );
            })}
          </div>
          {results.length === 0 && (
            <p role="status" className="px-3 py-2 text-sm text-text-secondary">
              No matching settings. Try a shorter search.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
