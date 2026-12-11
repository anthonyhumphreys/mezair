import { useEffect, useState } from 'react';
import { pollWhileVisible } from '../../utils/visible-polling';
import type { ReactNode } from 'react';
import { Loader2, Plug, Unplug } from 'lucide-react';
import type { AgentProvider } from '../../../shared/types';
import type {
  CloudAgentProviderStatus,
  CloudAgentSettingsSnapshot,
} from '../../../shared/cloud-agent';
import { settingsPanelDomId } from './settings-route';
import { SettingsLink } from '../shared/SettingsLink';
import { GrokCloudPanel } from './GrokCloudPanel';

const PROVIDERS = [
  { id: 'codex', label: 'Codex' },
  { id: 'cursor', label: 'Legacy Cursor SDK' },
  { id: 'devin', label: 'Devin' },
  { id: 'openai', label: 'OpenAI API' },
  { id: 'azure', label: 'Azure Foundry' },
  { id: 'llmgateway', label: 'LLMGateway' },
] as const;

function providerGuidance(status: CloudAgentProviderStatus): ReactNode {
  if (!status.enabled) return null;
  if (status.connectionState === 'locked') {
    return <SettingsLink to="privacy#credential-storage">Unlock credential storage</SettingsLink>;
  }
  if (status.provider === 'codex') {
    if (status.codexAuth?.hostLogin && status.codexAuth.savedApiKey)
      return 'Codex sign-in and API key available';
    if (status.codexAuth?.hostLogin) return 'Codex sign-in available';
    if (status.codexAuth?.savedApiKey) return 'API key available';
    return (
      <>
        Sign in on the worker or{' '}
        <SettingsLink to="providers#openai-key">save an API key</SettingsLink>
      </>
    );
  }
  if (status.connected)
    return status.provider === 'cursor' || status.provider === 'devin'
      ? 'Connected'
      : 'Credentials saved';
  if (status.provider === 'azure')
    return <SettingsLink to="providers#azure-worker">Set up Azure for workers</SettingsLink>;
  if (status.provider === 'openai')
    return <SettingsLink to="providers#openai-key">Save an OpenAI API key</SettingsLink>;
  if (status.provider === 'llmgateway')
    return <SettingsLink to="providers#agent-providers">Connect LLMGateway</SettingsLink>;
  return status.detail ?? cloudAgentStatusLabel(status);
}

export function cloudAgentStatusLabel(status: CloudAgentProviderStatus | undefined): string {
  if (!status?.enabled) return 'Not allowed';
  switch (status.connectionState) {
    case 'connected':
      return 'Connected';
    case 'connecting':
      return 'Connecting';
    case 'locked':
      return 'Unlock saved credentials';
    case 'expired':
      return 'Connection expired';
    case 'disconnected':
      return 'Not connected';
    default:
      return 'Unavailable';
  }
}

export function CloudAgentSettingsPanel(): ReactNode {
  const [snapshot, setSnapshot] = useState<CloudAgentSettingsSnapshot | null>(null);
  const [busy, setBusy] = useState<AgentProvider | null>(null);
  const [signingIn, setSigningIn] = useState<AgentProvider | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connectionInProgress =
    busy !== null ||
    snapshot?.providers.some((provider) => provider.connectionState === 'connecting') === true;

  const refresh = async (): Promise<void> => {
    setSnapshot(await window.mezair.cloudAgentSettings.get());
  };

  useEffect(() => {
    let mounted = true;
    const load = () => {
      return window.mezair.cloudAgentSettings
        .get()
        .then((result) => {
          if (mounted) setSnapshot(result);
        })
        .catch((cause: unknown) => {
          if (mounted) setError(cause instanceof Error ? cause.message : String(cause));
        });
    };
    const stop = connectionInProgress ? pollWhileVisible(load, 2000) : undefined;
    if (!connectionInProgress) void load();
    return () => {
      mounted = false;
      stop?.();
    };
  }, [connectionInProgress]);

  const act = async (
    provider: AgentProvider,
    action: () => Promise<CloudAgentSettingsSnapshot | void>,
  ) => {
    setBusy(provider);
    setError(null);
    try {
      const result = await action();
      if (result) setSnapshot(result);
      else await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
      setSigningIn(null);
    }
  };

  return (
    <section
      id={settingsPanelDomId('cloud-agents')}
      className="space-y-4 rounded-lg border border-border bg-bg-secondary p-5"
      aria-labelledby="cloud-agents-title"
    >
      <div>
        <h3 id="cloud-agents-title" className="text-base font-semibold text-text-primary">
          Cloud agents
        </h3>
        <p className="mt-1 text-sm leading-5 text-text-secondary">
          Choose providers for Mezair Cloud Agents and your own cloud machines. You confirm
          credential sharing when you start a chat.
        </p>
        {snapshot && !snapshot.mezairCloudAgentsEnabled && (
          <p className="mt-2 text-xs leading-5 text-text-secondary">
            Mezair Cloud Agents are off in this build. You can still configure your own workers.
          </p>
        )}
      </div>
      {snapshot === null && !error && (
        <p role="status" className="text-xs text-text-secondary">
          Loading provider access…
        </p>
      )}
      <div className="divide-y divide-border-subtle">
        {PROVIDERS.map(({ id, label }) => {
          const status = snapshot?.providers.find((item) => item.provider === id);
          const connecting = signingIn === id || status?.connectionState === 'connecting';
          const connectionProvider = id === 'cursor' || id === 'devin';
          return (
            <div key={id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
              <div className="min-w-0 flex-1 basis-40">
                <div className="text-sm font-medium text-text-primary">{label}</div>
                {status?.enabled && (
                  <div className="mt-0.5 text-xs leading-5 text-text-secondary">
                    {providerGuidance(status)}
                  </div>
                )}
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-3">
                <label className="order-last flex cursor-pointer items-center gap-2 py-1 text-xs text-text-secondary">
                  <input
                    aria-label={`Allow ${label} for cloud agents`}
                    type="checkbox"
                    checked={status?.enabled ?? false}
                    disabled={snapshot === null || busy !== null}
                    onChange={(event) =>
                      void act(id, () =>
                        window.mezair.cloudAgentSettings.setEnabled(id, event.target.checked),
                      )
                    }
                    className="h-4 w-4 accent-accent focus-visible:ring-2 focus-visible:ring-accent"
                  />
                  Allow
                </label>
                {connectionProvider &&
                  (status?.enabled || status?.connected || connecting) &&
                  (status?.connected ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs text-text-secondary hover:bg-bg-tertiary disabled:opacity-50"
                      disabled={busy !== null}
                      onClick={() =>
                        void act(id, () => window.mezair.cloudAgentSettings.disconnect(id))
                      }
                    >
                      <Unplug size={12} /> Disconnect
                    </button>
                  ) : connecting ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs text-text-secondary hover:bg-bg-tertiary disabled:opacity-50"
                      onClick={() => {
                        setError(null);
                        void window.mezair.cloudAgentSettings
                          .cancelConnection(id)
                          .then(async () =>
                            setSnapshot(await window.mezair.cloudAgentSettings.get()),
                          )
                          .catch((cause: unknown) =>
                            setError(cause instanceof Error ? cause.message : String(cause)),
                          );
                      }}
                    >
                      <Loader2 size={12} className="animate-spin" /> Cancel connection
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs text-text-secondary hover:bg-bg-tertiary disabled:opacity-50"
                      disabled={
                        !status?.enabled || busy !== null || status.connectionState === 'locked'
                      }
                      onClick={() =>
                        void act(id, async () => {
                          setSigningIn(id);
                          const result = await window.mezair.cloudAgentSettings.connect(id);
                          if (result.error) setError(result.error);
                          return result.snapshot;
                        })
                      }
                    >
                      <Plug size={12} />
                      Connect
                    </button>
                  ))}
              </div>
            </div>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      <div className="space-y-3 border-t border-border pt-4">
        <div>
          <h4 className="text-sm font-semibold text-text-primary">Provider cloud sessions</h4>
          <p className="mt-1 text-xs leading-5 text-text-secondary">
            Open Chat setup → Provider cloud sessions to work directly with Codex, Devin, Claude
            Code on the web or Grok Build Cloud. These sessions run with the provider, outside your
            worker permissions.
          </p>
        </div>
        <GrokCloudPanel
          legacyConnected={
            snapshot?.providers.some(
              (provider) => provider.provider === 'cursor' && provider.connected,
            ) ?? false
          }
        />
      </div>
    </section>
  );
}
