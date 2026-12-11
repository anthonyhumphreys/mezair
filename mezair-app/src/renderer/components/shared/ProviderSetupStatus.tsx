import { useCallback, useEffect, useRef, useState } from 'react';
import { providerSetupHint, type ProviderSetup } from '../../../shared/provider-setup';
import type { AgentProvider } from '../../../shared/types';
import { MODEL_PROVIDER_LABELS } from '../../utils/model-picker';

/** Keep the setup check distinct from an explicit, potentially billable test. */
export function ProviderSetupStatus({ provider }: { provider: AgentProvider }) {
  const [check, setCheck] = useState<{ provider: AgentProvider; status?: ProviderSetup }>();
  const generation = useRef(0);
  const refresh = useCallback(() => {
    const request = ++generation.current;
    setCheck({ provider });
    void window.mezair.settings
      .checkProviderSetup(provider)
      .catch(() => 'unknown' as const)
      .then((status) => {
        if (request === generation.current) setCheck({ provider, status });
      });
  }, [provider]);
  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      generation.current++;
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);
  const status = check?.provider === provider ? check.status : undefined;
  const hint = status && providerSetupHint(provider, status);
  const summary =
    status === 'signed-in'
      ? 'Signed in'
      : status === 'installed'
        ? 'CLI installed'
        : 'Configuration found';
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs leading-5 text-text-secondary">
      <span role="status">
        {status ? (
          <>
            <span className={hint ? 'text-warning' : 'text-text-primary'}>
              {MODEL_PROVIDER_LABELS[provider]}
            </span>
            {' · '}
            {hint ?? summary}
          </>
        ) : (
          'Checking local setup…'
        )}
      </span>
      {hint && (
        <button
          type="button"
          className="rounded text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          onClick={refresh}
        >
          Check again
        </button>
      )}
    </div>
  );
}
