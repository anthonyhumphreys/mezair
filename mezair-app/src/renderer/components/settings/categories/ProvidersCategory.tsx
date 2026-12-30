import { MuseConnection } from '../MuseConnection';
import { isLocalChatOnlyProvider } from '../../../../shared/agent-providers';
import { ProviderSetupStatus } from '../../shared/ProviderSetupStatus';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AlertTriangle, ChevronDown, Loader2, Save } from 'lucide-react';
import type {
  AgentProvider,
  AppSettings,
  LocalLlmProvider,
  LlmGatewayBillingMode,
  ReasoningEffort,
} from '../../../../shared/types';
import { DEFAULT_CODEX_MODEL, resolveModelReasoningEffort } from '../../../../shared/codex-models';
import { AzureCliSetup } from '../../shared/AzureCliSetup';
import { SettingsLink } from '../../shared/SettingsLink';
import { azureEndpoint } from '../../../../shared/azure-endpoint';
import { settingsPanelDomId } from '../settings-route';
import { dispatchCodexSelectionChanged } from '../../../utils/codex-selection';
import { selectPrimaryAgentProvider } from '../../../utils/agent-provider-settings';
import { Button } from '../../ui';
import { CodexRuntimeSetup } from '../CodexRuntimeSetup';
import { AGENT_PROVIDER_OPTIONS } from '../agent-provider-options';
import { useSettingsContext } from '../SettingsContext';
import { useProviderCatalog } from '../useProviderCatalog';
import {
  AZURE_WORKER_CREDENTIAL_KEYS,
  PROVIDER_CREDENTIAL_KEYS,
  providerTestKeys,
} from '../settings-keys';
import {
  ButtonGrid,
  CapabilityChip,
  CredentialSaveControls,
  Field,
  ProviderButton,
  ReasoningButton,
  SettingsPanel,
  TestButton,
  type TestStatus,
} from '../settings-ui';

function formatReasoningLabel(effort: ReasoningEffort): string {
  if (effort === 'xhigh') return 'Extra High';
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

function describeReasoningEffort(effort: ReasoningEffort): string {
  switch (effort) {
    case 'none':
      return 'No extended reasoning';
    case 'minimal':
      return 'Tiny prompts';
    case 'low':
      return 'Quick scoped work';
    case 'medium':
      return 'Default coding';
    case 'high':
      return 'Complex changes';
    case 'xhigh':
      return 'Hard tradeoffs';
    case 'max':
      return 'Deep single task';
    case 'ultra':
      return 'Subagent work';
    case 'persistent':
      return 'Long-running tasks';
  }
}

function formatModelTokenLimit(tokens: number): string {
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(
    tokens,
  );
}

function formatModelPrice(price: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 }).format(price);
}

function AgentProviderManager({
  primaryProvider,
  enabledProviders,
  onSetPrimary,
  onToggle,
}: {
  primaryProvider: AgentProvider;
  enabledProviders: AgentProvider[];
  onSetPrimary: (provider: AgentProvider) => void;
  onToggle: (provider: AgentProvider) => void;
}) {
  return (
    <div className="space-y-4">
      <label className="block space-y-1 text-sm text-text-secondary">
        <span>Main agent</span>
        <select
          value={primaryProvider}
          onChange={(event) => onSetPrimary(event.target.value as AgentProvider)}
          className="w-full rounded-md border border-border bg-bg-primary px-3 py-2 text-text-primary focus:border-accent focus:outline-none"
        >
          {AGENT_PROVIDER_OPTIONS.filter((option) => !isLocalChatOnlyProvider(option.id)).map(
            (option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ),
          )}
        </select>
      </label>

      <details className="border-b border-border-subtle pb-3">
        <summary className="cursor-pointer text-sm font-medium text-text-primary">
          Additional providers ({enabledProviders.filter((id) => id !== primaryProvider).length}{' '}
          enabled)
        </summary>
        <p className="my-3 text-xs text-text-secondary">
          Enabled providers appear in the model picker. Muse Code and Antigravity are available for
          Desktop and Companion chat. Your main agent stays enabled.
        </p>
        <div className="space-y-3">
          {AGENT_PROVIDER_OPTIONS.map((option) => (
            <label key={option.id} className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={enabledProviders.includes(option.id)}
                disabled={primaryProvider === option.id}
                onChange={() => onToggle(option.id)}
                className="mt-1 accent-accent"
              />
              <span>
                <span className="block text-text-primary">
                  {option.label}
                  {primaryProvider === option.id ? ' (main)' : ''}
                </span>
                <span className="block text-xs text-text-secondary">{option.description}</span>
              </span>
            </label>
          ))}
        </div>
      </details>
    </div>
  );
}

/** One provider's connection: a status line that opens by itself when it needs a hand. */
function ConnectionRow({
  id,
  title,
  status,
  attention = false,
  children,
}: {
  id?: string;
  title: string;
  status: string;
  attention?: boolean;
  children: ReactNode;
}) {
  // Fixing the problem must not close the row while someone is still typing in it.
  const [open, setOpen] = useState(attention);
  useEffect(() => {
    if (attention) setOpen(true);
  }, [attention]);
  return (
    <details
      id={id}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group/row border-b border-border-subtle"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded py-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
        <ChevronDown
          size={14}
          aria-hidden="true"
          className="-rotate-90 text-text-tertiary transition-transform group-open/row:rotate-0 motion-reduce:transition-none"
        />
        <span className="font-medium text-text-primary">{title}</span>
        <span
          role="status"
          className="ml-auto inline-flex items-center gap-1.5 text-xs text-text-secondary"
        >
          {attention && <AlertTriangle size={13} className="text-warning" aria-hidden="true" />}
          {status}
        </span>
      </summary>
      <div className="space-y-3 pb-4 pl-6">{children}</div>
    </details>
  );
}

export function ProvidersCategory() {
  const { draft, reportError, registerPendingEdit } = useSettingsContext();
  const [setupRevision, setSetupRevision] = useState(0);
  const { settings } = draft;
  const {
    provider,
    enabledProviders,
    selectedModelId,
    modelOptions,
    modelsFor,
    codexStatus,
    setCodexStatus,
    cursorStatus,
    claudeStatus,
    setClaudeStatus,
    devinStatus,
    setDevinStatus,
    museStatus,
    museChecking,
    museEnabled,
    refreshMuse,
    agyEnabled,
    agyStatus,
    agyChecking,
    agyStatusError,
    refreshAgyStatus,
    llmGatewayStatus,
    setLlmGatewayStatus,
    localLlmCapabilities,
    setLocalLlmCapabilities,
  } = useProviderCatalog(settings);

  const [llmStatus, setLlmStatus] = useState<TestStatus>('idle');
  const [localLlmStatus, setLocalLlmStatus] = useState<TestStatus>('idle');
  const [claudeSigningIn, setClaudeSigningIn] = useState(false);
  const [devinSigningIn, setDevinSigningIn] = useState(false);
  const [llmGatewayConnecting, setLlmGatewayConnecting] = useState(false);
  const llmGatewayRequestId = useRef(0);
  const [savedAgentMaxThreads, setSavedAgentMaxThreads] = useState(6);
  const [agentMaxThreads, setAgentMaxThreads] = useState(6);
  const [agentMaxThreadsSaving, setAgentMaxThreadsSaving] = useState(false);
  const [agentMaxThreadsError, setAgentMaxThreadsError] = useState<string | null>(null);
  const [savingCredentialsForTest, setSavingCredentialsForTest] = useState(false);

  useEffect(() => {
    if (!codexStatus) return;
    const detected = codexStatus.agentMaxThreads ?? 6;
    // A status refresh must not discard a limit the user is still editing.
    setAgentMaxThreads((current) => (current === savedAgentMaxThreads ? detected : current));
    setSavedAgentMaxThreads(detected);
  }, [codexStatus]);

  const discardAgentLimit = useCallback(() => {
    setAgentMaxThreads(savedAgentMaxThreads);
    setAgentMaxThreadsError(null);
  }, [savedAgentMaxThreads]);

  const connectionInputs = JSON.stringify(
    [...PROVIDER_CREDENTIAL_KEYS, 'llmProvider', 'openaiModel'].map(
      (key) => settings[key as keyof AppSettings],
    ),
  );
  const localInputs = JSON.stringify(
    [
      'localLlmMode',
      'localLlmProvider',
      'ollamaEndpoint',
      'ollamaModel',
      'lmStudioEndpoint',
      'lmStudioModel',
    ].map((key) => settings[key as keyof AppSettings]),
  );
  const testInputsRef = useRef({ connectionInputs, localInputs });
  testInputsRef.current = { connectionInputs, localInputs };
  useEffect(() => {
    setLlmStatus('idle');
  }, [connectionInputs]);
  useEffect(() => {
    setLocalLlmStatus('idle');
  }, [localInputs]);

  const providerModels = modelOptions.filter((model) => model.provider === provider);
  const selectedModel = providerModels.find((model) => model.id === selectedModelId);
  const selectedLlmGatewayModel = llmGatewayStatus?.models.find(
    (model) => model.id === selectedModelId,
  );
  const reasoningOptions = selectedModel?.supportedReasoningEfforts ?? [];
  const selectedReasoningEffort = resolveModelReasoningEffort(
    selectedModel,
    settings.reasoningLevel,
  );
  const announceSelection = (patch: Partial<AppSettings>) => {
    const merged = { ...settings, ...patch };
    const nextProvider = merged.llmProvider ?? provider;
    const model = merged.openaiModel ?? (nextProvider === 'llmgateway' ? '' : DEFAULT_CODEX_MODEL);
    if (!model) return;
    dispatchCodexSelectionChanged({
      provider: nextProvider,
      model,
      reasoningEffort: merged.reasoningLevel,
    });
  };

  const updateModel = (modelId: string) => {
    const model = providerModels.find((option) => option.id === modelId);
    const patch: Partial<AppSettings> = { openaiModel: modelId };
    if (model?.supportedReasoningEfforts.length) {
      patch.reasoningLevel = resolveModelReasoningEffort(model, settings.reasoningLevel);
    }
    draft.updateMany(patch);
    announceSelection(patch);
  };

  const updateReasoning = (effort: ReasoningEffort) => {
    const patch = { openaiModel: selectedModelId, reasoningLevel: effort };
    draft.updateMany(patch);
    announceSelection(patch);
  };

  const setPrimaryProvider = (nextProvider: AgentProvider) => {
    const next = selectPrimaryAgentProvider(settings, nextProvider, {
      claude: claudeStatus?.models.map((model) => model.id) ?? [],
      cursor: cursorStatus?.models.map((model) => model.id) ?? [],
      devin: devinStatus?.models.map((model) => model.id) ?? [],
    });
    const nextModel = modelsFor(nextProvider, next.openaiModel ?? null).find(
      (option) => option.id === next.openaiModel,
    );
    if (nextModel?.supportedReasoningEfforts.length) {
      next.reasoningLevel = resolveModelReasoningEffort(nextModel, settings.reasoningLevel);
    }
    draft.updateMany(next);
    announceSelection(next);
  };

  const toggleProvider = (providerId: AgentProvider) => {
    if (providerId === provider) return;
    const current = new Set(settings.enabledLlmProviders ?? [provider]);
    if (current.has(providerId)) current.delete(providerId);
    else current.add(providerId);
    current.add(provider);
    draft.update('enabledLlmProviders', [...current]);
  };

  const saveAgentMaxThreads = useCallback(async () => {
    if (!Number.isInteger(agentMaxThreads) || agentMaxThreads < 1 || agentMaxThreads > 64) {
      setAgentMaxThreadsError('Choose a whole number between 1 and 64.');
      return false;
    }
    setAgentMaxThreadsSaving(true);
    setAgentMaxThreadsError(null);
    try {
      const status = await window.mezair.settings.setCodexAgentMaxThreads(agentMaxThreads);
      setCodexStatus(status);
      setSavedAgentMaxThreads(status.agentMaxThreads ?? agentMaxThreads);
      return true;
    } catch (err) {
      setAgentMaxThreadsError(
        err instanceof Error ? err.message : 'Failed to update the Codex agent limit.',
      );
      return false;
    } finally {
      setAgentMaxThreadsSaving(false);
    }
  }, [agentMaxThreads]);

  useEffect(() => {
    registerPendingEdit(
      'agent-limit',
      agentMaxThreads !== savedAgentMaxThreads || agentMaxThreadsSaving
        ? { discard: discardAgentLimit, save: saveAgentMaxThreads, saving: agentMaxThreadsSaving }
        : null,
    );
    return () => registerPendingEdit('agent-limit', null);
  }, [
    agentMaxThreads,
    savedAgentMaxThreads,
    agentMaxThreadsSaving,
    discardAgentLimit,
    saveAgentMaxThreads,
    registerPendingEdit,
  ]);

  /** Save only this panel's credential fields before a connection test (ST2). */
  const saveCredentialsForTest = async () => {
    setSavingCredentialsForTest(true);
    try {
      return await draft.saveKeys(providerTestKeys(provider));
    } finally {
      setSavingCredentialsForTest(false);
    }
  };

  const testLlm = async () => {
    const inputs = testInputsRef.current.connectionInputs;
    setLlmStatus('testing');
    reportError(null);
    try {
      if (!(await saveCredentialsForTest())) {
        if (inputs === testInputsRef.current.connectionInputs) setLlmStatus('error');
        return;
      }
      if (inputs !== testInputsRef.current.connectionInputs) return;
      const result = await window.mezair.settings.testFoundryConnection(provider);
      if (inputs !== testInputsRef.current.connectionInputs) return;
      setLlmStatus(result.ok ? 'ok' : 'error');
      if (result.error) reportError(result.error);
    } catch {
      if (inputs !== testInputsRef.current.connectionInputs) return;
      setLlmStatus('error');
      reportError('Could not complete the provider test. Check your sign-in and connection.');
    }
  };

  const testLocalLlm = async () => {
    const inputs = testInputsRef.current.localInputs;
    setLocalLlmStatus('testing');
    reportError(null);
    try {
      if (
        !(await draft.saveKeys([
          'localLlmMode',
          'localLlmProvider',
          'ollamaEndpoint',
          'ollamaModel',
          'lmStudioEndpoint',
          'lmStudioModel',
        ]))
      ) {
        if (inputs === testInputsRef.current.localInputs) setLocalLlmStatus('error');
        return;
      }
      if (inputs !== testInputsRef.current.localInputs) return;
      const result = await window.mezair.settings.testLocalLlm();
      if (inputs !== testInputsRef.current.localInputs) return;
      setLocalLlmStatus(result.ok ? 'ok' : 'error');
      if (result.error) reportError(result.error);
      setLocalLlmCapabilities(await window.mezair.settings.getLocalLlmCapabilities());
    } catch (error) {
      if (inputs !== testInputsRef.current.localInputs) return;
      setLocalLlmStatus('error');
      reportError(error instanceof Error ? error.message : 'Local connection test failed.');
    }
  };

  const connectLlmGateway = async (billingMode: LlmGatewayBillingMode) => {
    const requestId = ++llmGatewayRequestId.current;
    setLlmGatewayConnecting(true);
    reportError(null);
    try {
      const status = await window.mezair.settings.connectLlmGateway(billingMode);
      if (requestId !== llmGatewayRequestId.current) return;
      setLlmGatewayStatus(status);
      draft.applyPersisted({
        llmGatewayApiKey: '••••••••',
        llmGatewayBillingMode: billingMode,
      });
    } catch (error) {
      if (requestId === llmGatewayRequestId.current) {
        reportError(error instanceof Error ? error.message : 'Failed to connect LLMGateway');
      }
    } finally {
      if (requestId === llmGatewayRequestId.current) setLlmGatewayConnecting(false);
    }
  };

  const selectLlmGatewayBillingMode = (billingMode: LlmGatewayBillingMode) => {
    if (llmGatewayConnecting) return;
    const requestId = ++llmGatewayRequestId.current;
    draft.updateMany({ llmGatewayBillingMode: billingMode, openaiModel: undefined }, 'manual');
    setLlmGatewayStatus(null);
    void window.mezair.settings
      .getLlmGatewayStatus(true, billingMode)
      .then((status) => {
        if (requestId === llmGatewayRequestId.current) setLlmGatewayStatus(status);
      })
      .catch((error) => {
        if (requestId === llmGatewayRequestId.current) {
          reportError(error instanceof Error ? error.message : 'Failed to load LLMGateway models');
        }
      });
  };

  const disconnectLlmGateway = async () => {
    const requestId = ++llmGatewayRequestId.current;
    setLlmGatewayConnecting(true);
    reportError(null);
    try {
      const status = await window.mezair.settings.disconnectLlmGateway();
      if (requestId !== llmGatewayRequestId.current) return;
      setLlmGatewayStatus(status);
      draft.applyPersisted({ llmGatewayApiKey: undefined });
    } catch (error) {
      if (requestId === llmGatewayRequestId.current) {
        reportError(error instanceof Error ? error.message : 'Failed to disconnect LLMGateway');
      }
    } finally {
      if (requestId === llmGatewayRequestId.current) setLlmGatewayConnecting(false);
    }
  };

  const startDevinLogin = () => {
    setDevinSigningIn(true);
    void window.mezair.settings
      .startDevinLogin()
      .then(() => window.mezair.settings.getDevinStatus())
      .then(setDevinStatus)
      .catch(console.warn)
      .finally(() => setDevinSigningIn(false));
  };

  return (
    <>
      <SettingsPanel
        panelId="agent-providers"
        title="Providers"
        description="Your main agent starts new chats and app tasks. Existing chats keep theirs."
        saveKeys={['llmProvider', 'enabledLlmProviders', ...PROVIDER_CREDENTIAL_KEYS]}
      >
        <AgentProviderManager
          primaryProvider={provider}
          enabledProviders={enabledProviders}
          onSetPrimary={setPrimaryProvider}
          onToggle={toggleProvider}
        />
        {llmStatus === 'idle' && <ProviderSetupStatus key={setupRevision} provider={provider} />}

        {enabledProviders.includes('claude') && (
          <ConnectionRow
            title="Claude Code"
            status={
              !claudeStatus
                ? 'Checking…'
                : !claudeStatus.installed
                  ? 'Not installed'
                  : claudeStatus.authenticated === false
                    ? 'Sign-in needed'
                    : claudeStatus.authenticated
                      ? 'Signed in'
                      : 'Installed'
            }
            attention={Boolean(
              claudeStatus && (!claudeStatus.installed || claudeStatus.authenticated === false),
            )}
          >
            <p className="text-sm text-text-secondary">
              Claude Code uses your installed CLI and its local sign-in. Use CLI default keeps your
              configured model. You can select another model below or in chat.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {claudeStatus?.installed && claudeStatus.authenticated !== true && (
                <Button
                  disabled={claudeSigningIn}
                  onClick={async () => {
                    setClaudeSigningIn(true);
                    try {
                      const result = await window.mezair.settings.startClaudeLogin();
                      if (!result.ok)
                        reportError(result.error ?? 'Unable to start Claude Code sign-in.');
                    } catch (error) {
                      reportError(
                        error instanceof Error ? error.message : 'Claude Code sign-in failed.',
                      );
                    } finally {
                      setClaudeSigningIn(false);
                    }
                  }}
                >
                  Sign in with Claude Code
                </Button>
              )}
              <Button
                variant="secondary"
                onClick={() =>
                  void window.mezair.settings
                    .getClaudeStatus(true)
                    .then(setClaudeStatus)
                    .catch(console.warn)
                }
              >
                Check again
              </Button>
              <span className="text-xs text-text-tertiary">
                {!claudeStatus
                  ? 'Checking for Claude Code…'
                  : !claudeStatus.installed
                    ? 'Claude Code was not detected. Install it, then check again.'
                    : `${claudeStatus.version ?? 'Claude Code installed'} · ${claudeStatus.authenticated === true ? 'signed in' : claudeStatus.authenticated === false ? 'sign-in required' : 'sign-in status unavailable'}`}
              </span>
            </div>
            <p className="text-xs text-text-tertiary">
              You can also sign in from a terminal with <code>claude auth login</code>.
            </p>
          </ConnectionRow>
        )}

        {enabledProviders.includes('cursor') && (
          <ConnectionRow
            title="Grok Build"
            status={
              !cursorStatus ? 'Checking…' : cursorStatus.installed ? 'Installed' : 'Not installed'
            }
            attention={cursorStatus?.installed === false}
          >
            <p className="text-sm text-text-secondary">
              Sign in with <code>grok login</code> for Grok Build CLI 2.x, or run{' '}
              <code>cursor-agent login</code> for the legacy Cursor CLI. Mezair uses the legacy CLI
              for new runs when both are installed.
            </p>
          </ConnectionRow>
        )}

        {enabledProviders.includes('devin') && (
          <ConnectionRow
            title="Devin"
            status={
              !devinStatus
                ? 'Checking…'
                : !devinStatus.installed
                  ? 'Not installed'
                  : devinStatus.authenticated === false
                    ? 'Sign-in needed'
                    : devinStatus.authenticated
                      ? 'Signed in'
                      : 'Installed'
            }
            attention={Boolean(
              devinStatus &&
              (!devinStatus.installed || devinStatus.authenticated === false || devinStatus.error),
            )}
          >
            <p className="text-sm text-text-secondary">
              Devin runs locally through the installed Devin CLI (<code>devin acp</code>) and your
              Devin sign-in.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {devinStatus?.installed && devinStatus.authenticated === false && (
                <Button disabled={devinSigningIn} onClick={startDevinLogin}>
                  {devinSigningIn && <Loader2 size={14} className="animate-spin" />}
                  Sign in with Devin
                </Button>
              )}
              {!devinStatus?.installed && (
                <Button
                  variant="secondary"
                  onClick={() =>
                    void window.mezair.settings
                      .getDevinStatus()
                      .then(setDevinStatus)
                      .catch(console.warn)
                  }
                >
                  Check again
                </Button>
              )}
              <span className="text-xs text-text-tertiary">
                {!devinStatus
                  ? 'Checking for the Devin CLI…'
                  : !devinStatus.installed
                    ? 'Devin CLI was not detected. Install it, then check again.'
                    : devinStatus.authenticated === false
                      ? `${devinStatus.version ?? 'Devin CLI installed'} · sign-in required — the button opens a browser login (equivalent to devin auth login).`
                      : `${devinStatus.version ?? 'Devin CLI installed'} · ${
                          devinStatus.models.length
                        } models detected`}
              </span>
            </div>
            {devinStatus?.error && <p className="text-xs text-error">{devinStatus.error}</p>}
          </ConnectionRow>
        )}

        {museEnabled && (
          <ConnectionRow
            title="Muse Code"
            status={
              museChecking || !museStatus
                ? 'Checking…'
                : museStatus.state === 'ready'
                  ? 'Signed in'
                  : 'Needs attention'
            }
            attention={Boolean(!museChecking && museStatus && museStatus.state !== 'ready')}
          >
            <MuseConnection
              status={museStatus}
              checking={museChecking}
              refresh={() => void refreshMuse(true)}
            />
          </ConnectionRow>
        )}
        {agyEnabled && (
          <ConnectionRow
            title="Antigravity"
            status={
              agyChecking || (!agyStatus && !agyStatusError)
                ? 'Checking…'
                : agyStatusError
                  ? 'Could not check'
                  : agyStatus?.installed
                    ? agyStatus.models.length
                      ? `${agyStatus.models.length} ${agyStatus.models.length === 1 ? 'model' : 'models'}`
                      : 'Auto only'
                    : 'Not installed'
            }
            attention={agyStatusError || agyStatus?.installed === false}
          >
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                disabled={agyChecking}
                onClick={() => void refreshAgyStatus(true)}
              >
                Refresh Antigravity models
              </Button>
              <span role="status" className="text-sm text-text-secondary">
                {agyChecking || (!agyStatus && !agyStatusError)
                  ? 'Checking for the Antigravity CLI…'
                  : agyStatusError
                    ? 'Could not check the Antigravity CLI.'
                    : agyStatus?.installed
                      ? `Antigravity CLI detected${agyStatus.version ? ` · ${agyStatus.version}` : ''}`
                      : 'Antigravity CLI was not detected. Install the agy CLI and check again.'}
              </span>
            </div>
            {agyStatus?.installed &&
              (agyStatus.models.length ? (
                <ul
                  aria-label="Antigravity models"
                  className="grid gap-1 text-xs text-text-secondary sm:grid-cols-2"
                >
                  {agyStatus.models.map((model) => (
                    <li key={model.id}>{model.label}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-text-secondary">
                  No models returned by <code>agy models</code>. You can still select Auto.
                </p>
              ))}
            <p className="text-xs text-text-tertiary">
              Sign in from a local terminal with <code>agy acp --login</code>. Antigravity uses
              on-request tool approvals in Desktop and Companion chat.
            </p>
          </ConnectionRow>
        )}

        <ConnectionRow
          id={settingsPanelDomId('openai-key')}
          title="OpenAI API key"
          status={settings.openaiApiKey ? 'Added' : 'Not added'}
          attention={
            enabledProviders.includes('openai') &&
            !settings.openaiApiKey &&
            !draft.dirtyKeys.has('openaiApiKey')
          }
        >
          <p className="text-xs leading-5 text-text-secondary">
            Used by the OpenAI API or when you choose to share a key with a Codex worker. Codex CLI
            can use your existing sign-in.
          </p>
          <Field
            label="OpenAI API key"
            value={settings.openaiApiKey ?? ''}
            onChange={(v) => draft.update('openaiApiKey', v)}
            type="password"
            placeholder="sk-..."
            saveKey="openaiApiKey"
          />
        </ConnectionRow>

        {enabledProviders.includes('llmgateway') && (
          <ConnectionRow
            title="LLMGateway"
            status={
              !llmGatewayStatus
                ? 'Checking…'
                : llmGatewayStatus.credentialStatus === 'invalid'
                  ? 'Needs attention'
                  : llmGatewayStatus.connected
                    ? 'Connected'
                    : 'Not connected'
            }
            attention={Boolean(
              llmGatewayStatus &&
              (!llmGatewayStatus.connected || llmGatewayStatus.credentialStatus === 'invalid'),
            )}
          >
            <div>
              <p className="text-sm font-medium text-text-primary">LLMGateway account</p>
              <p className="mt-1 text-xs text-text-tertiary">
                Browser login mints a gateway key for Mezair and stores it with Electron&apos;s
                encrypted credential storage.
              </p>
            </div>
            <ButtonGrid>
              <ProviderButton
                label="DevPass"
                description="Use subscription billing and canonical model IDs"
                active={(settings.llmGatewayBillingMode ?? 'devpass') === 'devpass'}
                disabled={llmGatewayConnecting}
                onClick={() => selectLlmGatewayBillingMode('devpass')}
              />
              <ProviderButton
                label="Pay as you go"
                description="Use gateway credits and provider-pinned model IDs"
                active={settings.llmGatewayBillingMode === 'payg'}
                disabled={llmGatewayConnecting}
                onClick={() => selectLlmGatewayBillingMode('payg')}
              />
            </ButtonGrid>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                disabled={llmGatewayConnecting}
                onClick={() => void connectLlmGateway(settings.llmGatewayBillingMode ?? 'devpass')}
              >
                {llmGatewayConnecting && <Loader2 size={14} className="animate-spin" />}
                {llmGatewayStatus?.connected ? 'Reconnect' : 'Connect in browser'}
              </Button>
              {llmGatewayStatus && llmGatewayStatus.credentialStatus !== 'missing' && (
                <Button
                  variant="secondary"
                  disabled={llmGatewayConnecting}
                  onClick={() => void disconnectLlmGateway()}
                >
                  Remove from Mezair
                </Button>
              )}
              <span className="text-xs text-text-tertiary">
                {llmGatewayStatus?.connected && llmGatewayStatus.credentialStatus === 'valid'
                  ? `Connected · ${llmGatewayStatus.models.length} available models`
                  : llmGatewayStatus?.credentialStatus === 'invalid'
                    ? 'Credentials need attention'
                    : 'Not connected'}
              </span>
            </div>
            <CodexRuntimeSetup
              onStatusChanged={async () =>
                setCodexStatus(await window.mezair.settings.getCodexStatus())
              }
            />
            <Field
              label="API key (alternative)"
              value={settings.llmGatewayApiKey ?? ''}
              onChange={(value) => draft.update('llmGatewayApiKey', value)}
              type="password"
              placeholder="llmgtwy_..."
              saveKey="llmGatewayApiKey"
            />
            {llmGatewayStatus?.error && (
              <p className="text-xs text-error">{llmGatewayStatus.error}</p>
            )}
          </ConnectionRow>
        )}

        {enabledProviders.includes('azure') && (
          <ConnectionRow title="Azure AI Foundry" status="Set up through the Azure CLI">
            <AzureCliSetup />
            <SettingsLink className="text-xs" to="providers#azure-worker">
              Set up Azure for cloud agents
            </SettingsLink>
          </ConnectionRow>
        )}

        <CredentialSaveControls
          keys={PROVIDER_CREDENTIAL_KEYS}
          onSaved={() => setSetupRevision((revision) => revision + 1)}
        />

        {provider !== 'azure' && !isLocalChatOnlyProvider(provider) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <TestButton
              status={llmStatus}
              onClick={testLlm}
              savingCredentials={savingCredentialsForTest}
              label="Save and send test"
            />
            <p className="text-xs text-text-secondary">
              Sends one short prompt. Provider usage may apply.
            </p>
          </div>
        )}
      </SettingsPanel>

      <SettingsPanel
        panelId="model"
        title="Default model"
        description="What new chats start with. You can switch in any chat."
        saveKeys={['openaiModel', 'reasoningLevel']}
        autosave
      >
        {provider === 'claude' && (
          <div className="space-y-2 rounded-md border border-border bg-bg-primary p-4">
            <label className="block text-sm text-text-secondary" htmlFor="settings-claude-model">
              Primary Claude model
            </label>
            <input
              id="settings-claude-model"
              list="settings-claude-models"
              value={settings.openaiModel ?? 'auto'}
              onChange={(event) => {
                draft.update('openaiModel', event.target.value);
                announceSelection({ openaiModel: event.target.value });
              }}
              className="w-full rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none focus:border-accent"
            />
            <datalist id="settings-claude-models">
              {modelsFor('claude', null).map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </datalist>
            <p className="text-xs text-text-tertiary">
              Choose a model or enter a Claude model ID. Auto uses your CLI configuration. Model
              access and usage limits follow your Claude plan.
            </p>
          </div>
        )}

        {provider === 'cursor' && (
          <div className="space-y-2 rounded-md border border-border bg-bg-primary p-4">
            <label className="block text-sm text-text-secondary">Primary Grok Build model</label>
            <input
              list="settings-cursor-models"
              value={settings.openaiModel ?? 'auto'}
              onChange={(event) => draft.update('openaiModel', event.target.value)}
              className="w-full rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none focus:border-accent"
            />
            <datalist id="settings-cursor-models">
              {(cursorStatus?.models ?? []).map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </datalist>
            <p className="text-xs text-text-tertiary">
              {cursorStatus?.installed
                ? `${cursorStatus.runtime === 'legacy' ? 'Legacy Cursor CLI' : 'Grok Build CLI'}${cursorStatus.version ? ` · ${cursorStatus.version}` : ''} · ${
                    cursorStatus.models.length
                  } models detected`
                : 'Install Grok Build CLI 2.x or the legacy Cursor CLI.'}
            </p>
          </div>
        )}

        {provider === 'devin' && (
          <div className="space-y-2 rounded-md border border-border bg-bg-primary p-4">
            <label className="block text-sm text-text-secondary">Primary Devin model</label>
            <input
              list="settings-devin-models"
              value={settings.openaiModel ?? 'auto'}
              onChange={(event) => draft.update('openaiModel', event.target.value)}
              className="w-full rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none focus:border-accent"
            />
            <datalist id="settings-devin-models">
              <option value="auto">Auto (Devin default)</option>
              {(devinStatus?.models ?? []).map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </datalist>
            <p className="text-xs text-text-tertiary">
              {devinStatus?.installed
                ? `${devinStatus.version ?? 'Devin CLI installed'} · ${
                    devinStatus.models.length
                  } models detected${
                    devinStatus.defaultModel ? ` · default: ${devinStatus.defaultModel}` : ''
                  }`
                : 'Devin CLI was not detected. Install it or enter a model id manually.'}
            </p>
          </div>
        )}

        {(provider === 'codex' || provider === 'openai' || provider === 'azure') && (
          <div className="space-y-4 rounded-md border border-border bg-bg-primary p-4">
            <div className="space-y-1">
              <label htmlFor="settings-codex-model" className="block text-sm text-text-secondary">
                Model
              </label>
              <select
                id="settings-codex-model"
                value={selectedModelId}
                onChange={(event) => updateModel(event.target.value)}
                className="w-full rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none focus:border-accent"
              >
                {providerModels.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label} - {model.id}
                  </option>
                ))}
              </select>
              {selectedModel?.description && (
                <p className="text-sm text-text-secondary">{selectedModel.description}</p>
              )}
              <p className="text-xs text-text-tertiary">
                {codexStatus?.installed
                  ? `Codex CLI ${codexStatus.version ?? 'installed'}${
                      codexStatus.models?.length
                        ? ` · ${codexStatus.models.length} models detected`
                        : ' · using docs-backed defaults'
                    }`
                  : 'Using docs-backed model defaults until Codex CLI is available.'}
              </p>
              <details className="pt-2">
                <summary className="cursor-pointer rounded text-sm text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                  Codex capabilities and agent limit
                </summary>
                {(codexStatus === null || codexStatus.features) && (
                  <div
                    className="flex flex-wrap gap-2 pt-1"
                    aria-busy={codexStatus === null || undefined}
                  >
                    <CapabilityChip
                      label="Computer use"
                      active={Boolean(codexStatus?.features?.computer_use?.enabled)}
                    />
                    <CapabilityChip
                      label="Browser use"
                      active={Boolean(codexStatus?.features?.browser_use?.enabled)}
                    />
                    <CapabilityChip
                      label="Multi-agent"
                      active={Boolean(codexStatus?.features?.multi_agent?.enabled)}
                    />
                    <CapabilityChip
                      label="Voice"
                      active={Boolean(codexStatus?.features?.realtime_conversation?.enabled)}
                    />
                    <CapabilityChip
                      label={`Web search: ${codexStatus ? (codexStatus.webSearchMode ?? 'unknown') : 'checking'}`}
                      active={
                        Boolean(codexStatus?.webSearchMode) &&
                        codexStatus?.webSearchMode !== 'disabled'
                      }
                    />
                  </div>
                )}
                <div className="mt-4 flex items-end gap-3">
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor="codex-agent-max-threads"
                      className="block text-sm text-text-secondary"
                    >
                      Maximum concurrent agents
                    </label>
                    <input
                      id="codex-agent-max-threads"
                      type="number"
                      min={1}
                      max={64}
                      step={1}
                      value={agentMaxThreads}
                      onChange={(event) => setAgentMaxThreads(Number(event.target.value))}
                      className="mt-1 w-full rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none focus:border-accent"
                    />
                  </div>
                  <Button
                    variant="secondary"
                    onClick={saveAgentMaxThreads}
                    disabled={
                      agentMaxThreadsSaving ||
                      agentMaxThreads === savedAgentMaxThreads ||
                      !Number.isInteger(agentMaxThreads) ||
                      agentMaxThreads < 1 ||
                      agentMaxThreads > 64
                    }
                  >
                    {agentMaxThreadsSaving ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Save size={14} />
                    )}
                    Apply
                  </Button>
                </div>
                <p className="mt-1 text-xs text-text-tertiary">
                  Writes <code>[agents].max_threads</code> in the active Codex config.toml. The
                  primary agent counts toward this limit.
                </p>
                {agentMaxThreadsError && (
                  <p className="mt-1 text-xs text-error">{agentMaxThreadsError}</p>
                )}
              </details>
            </div>
          </div>
        )}

        {provider === 'llmgateway' && (
          <div className="space-y-4 rounded-md border border-border bg-bg-primary p-4">
            <div className="space-y-1">
              <label className="block text-sm text-text-secondary">LLMGateway model</label>
              <select
                value={selectedModelId}
                onChange={(event) => updateModel(event.target.value)}
                className="w-full rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none focus:border-accent"
              >
                {!selectedModelId && (
                  <option value="" disabled>
                    Select a gateway model
                  </option>
                )}
                {!llmGatewayStatus?.models.some((model) => model.id === selectedModelId) && (
                  <option value={selectedModelId}>{selectedModelId}</option>
                )}
                {(llmGatewayStatus?.models ?? []).map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.displayName} - {model.id}
                  </option>
                ))}
              </select>
              <p className="text-xs text-text-tertiary">
                Models come from the{' '}
                {settings.llmGatewayBillingMode === 'payg'
                  ? 'provider-pinned pay-as-you-go'
                  : 'canonical DevPass'}{' '}
                catalog. Only models with tool calling are shown.
              </p>
              {selectedLlmGatewayModel && (
                <div className="space-y-1 text-xs text-text-tertiary">
                  {selectedLlmGatewayModel.description && (
                    <p>{selectedLlmGatewayModel.description}</p>
                  )}
                  <p>
                    {selectedLlmGatewayModel.contextWindow
                      ? `${formatModelTokenLimit(selectedLlmGatewayModel.contextWindow)} context`
                      : 'Context limit unavailable'}
                    {selectedLlmGatewayModel.maxOutputTokens
                      ? ` · ${formatModelTokenLimit(selectedLlmGatewayModel.maxOutputTokens)} max output`
                      : ''}
                    {selectedLlmGatewayModel.inputPrice !== undefined &&
                    selectedLlmGatewayModel.outputPrice !== undefined
                      ? ` · $${formatModelPrice(selectedLlmGatewayModel.inputPrice)} input / $${formatModelPrice(selectedLlmGatewayModel.outputPrice)} output per 1M tokens`
                      : ''}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {reasoningOptions.length > 0 && (
          <div className="space-y-1">
            <label className="block text-sm text-text-secondary">Reasoning effort</label>
            <div className="grid gap-2 sm:grid-cols-4">
              {reasoningOptions.map((effort) => (
                <ReasoningButton
                  key={effort}
                  label={formatReasoningLabel(effort)}
                  description={describeReasoningEffort(effort)}
                  active={selectedReasoningEffort === effort}
                  onClick={() => updateReasoning(effort)}
                />
              ))}
            </div>
            {reasoningOptions.includes('max') && reasoningOptions.includes('ultra') && (
              <p className="text-xs text-text-tertiary">
                Max gives one task more depth. Ultra uses subagents for work that can split into
                meaningful parts.
              </p>
            )}
          </div>
        )}
      </SettingsPanel>

      <SettingsPanel
        expandable
        panelId="azure-worker"
        title="Azure worker connection"
        description="An Azure deployment for cloud agents and the theme designer. Local chat doesn't use it."
        saveKeys={AZURE_WORKER_CREDENTIAL_KEYS}
      >
        <Field
          label="Resource URL"
          value={settings.foundryEndpoint ?? ''}
          onChange={(value) => draft.update('foundryEndpoint', value)}
          placeholder="https://your-resource.openai.azure.com/openai/v1"
          saveKey="foundryEndpoint"
        />
        <Field
          label="Deployment name"
          value={settings.foundryDeploymentName ?? ''}
          onChange={(value) => draft.update('foundryDeploymentName', value)}
          placeholder="your-deployment"
          saveKey="foundryDeploymentName"
        />
        {settings.foundryEndpoint?.trim() && !azureEndpoint(settings.foundryEndpoint)?.v1 && (
          <Field
            label="API version for older resource URLs"
            value={settings.foundryApiVersion ?? ''}
            onChange={(value) => draft.update('foundryApiVersion', value)}
            placeholder="2025-04-01-preview"
            saveKey="foundryApiVersion"
          />
        )}
        <Field
          label="Azure API key"
          value={settings.foundryApiKey ?? ''}
          type="password"
          onChange={(value) => draft.update('foundryApiKey', value)}
          saveKey="foundryApiKey"
        />
        <p className="text-xs leading-5 text-text-secondary">
          Enter the key again if you change resources. Saving keeps it on this device. Allow Azure
          in <SettingsLink to="sync#cloud-agents">Cloud agents</SettingsLink> and confirm each
          session before sharing it with a worker.
        </p>
        <CredentialSaveControls keys={AZURE_WORKER_CREDENTIAL_KEYS} />
      </SettingsPanel>

      <SettingsPanel
        expandable
        panelId="local-model"
        title="Local model"
        description="Answer simple prompts on this computer. Anything that needs tools or deeper reasoning still goes to your main agent."
        saveKeys={[
          'localLlmMode',
          'localLlmProvider',
          'ollamaEndpoint',
          'ollamaModel',
          'lmStudioEndpoint',
          'lmStudioModel',
        ]}
        autosave
      >
        <ButtonGrid>
          <ProviderButton
            label="Off"
            description="Always use selected backend"
            active={(settings.localLlmMode ?? 'off') === 'off'}
            onClick={() => draft.update('localLlmMode', 'off')}
          />
          <ProviderButton
            label="Prefer simple"
            description="Try local model for small helper prompts"
            active={settings.localLlmMode === 'prefer-simple'}
            onClick={() => draft.update('localLlmMode', 'prefer-simple')}
          />
        </ButtonGrid>

        <div className="space-y-2">
          <label className="block text-sm text-text-secondary">Provider</label>
          <ButtonGrid>
            {(localLlmCapabilities?.providers ?? ['ollama', 'lm-studio']).map((providerId) => (
              <ProviderButton
                key={providerId}
                label={
                  providerId === 'apple'
                    ? 'Apple Intelligence'
                    : providerId === 'ollama'
                      ? 'Ollama'
                      : 'LM Studio'
                }
                description={
                  providerId === 'apple'
                    ? 'Private on-device Foundation Models'
                    : providerId === 'ollama'
                      ? 'OpenAI-compatible Ollama server'
                      : 'OpenAI-compatible LM Studio server'
                }
                active={settings.localLlmProvider === providerId}
                onClick={() => {
                  draft.update('localLlmProvider', providerId as LocalLlmProvider);
                  setLocalLlmStatus('idle');
                }}
              />
            ))}
          </ButtonGrid>
        </div>

        {settings.localLlmProvider === 'apple' && localLlmCapabilities?.apple && (
          <div className="rounded-md border border-border bg-bg-secondary p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-text-primary">
                {localLlmCapabilities.apple.available
                  ? 'Apple Intelligence is ready'
                  : 'Apple Intelligence is not available'}
              </span>
              {localLlmCapabilities.apple.backend && (
                <span className="rounded bg-bg-tertiary px-1.5 py-0.5 text-xs font-mono text-text-tertiary">
                  {localLlmCapabilities.apple.backend === 'fm-cli'
                    ? 'fm CLI'
                    : localLlmCapabilities.apple.backend === 'swift-helper-27'
                      ? 'Swift helper (macOS 27)'
                      : 'Swift helper'}
                </span>
              )}
            </div>
            {!localLlmCapabilities.apple.available && localLlmCapabilities.apple.reason && (
              <p className="text-xs text-text-secondary">
                {localLlmCapabilities.apple.reason === 'deviceNotEligible'
                  ? 'This Mac is not eligible for Apple Intelligence.'
                  : localLlmCapabilities.apple.reason === 'appleIntelligenceNotEnabled'
                    ? 'Apple Intelligence is disabled. Enable it in System Settings → Apple Intelligence.'
                    : localLlmCapabilities.apple.reason === 'modelNotReady'
                      ? 'The on-device model is still downloading or preparing. Try again shortly.'
                      : localLlmCapabilities.apple.reason === 'licenseRequired'
                        ? 'fm CLI is installed but its legal notice has not been accepted.'
                        : `Reason: ${localLlmCapabilities.apple.reason}`}
              </p>
            )}
            {localLlmCapabilities.apple.fmCli?.installed &&
              !localLlmCapabilities.apple.fmCli.licenseAccepted && (
                <p className="text-xs text-text-secondary">
                  macOS 27 ships the <code className="font-mono">fm</code> CLI, a faster backend
                  that also supports image prompts. Run{' '}
                  <code className="rounded bg-bg-tertiary px-1 py-0.5 font-mono">
                    sudo fm license
                  </code>{' '}
                  once to enable it.
                </p>
              )}
            <div className="flex flex-wrap gap-1.5">
              {localLlmCapabilities.apple.features.streaming && (
                <span className="rounded bg-bg-tertiary px-1.5 py-0.5 text-xs text-text-secondary">
                  streaming
                </span>
              )}
              {localLlmCapabilities.apple.features.images && (
                <span className="rounded bg-bg-tertiary px-1.5 py-0.5 text-xs text-text-secondary">
                  image prompts
                </span>
              )}
              {localLlmCapabilities.apple.features.tokenCounting && (
                <span className="rounded bg-bg-tertiary px-1.5 py-0.5 text-xs text-text-secondary">
                  token counting
                </span>
              )}
              {localLlmCapabilities.apple.contextSize && (
                <span className="rounded bg-bg-tertiary px-1.5 py-0.5 text-xs text-text-secondary">
                  {localLlmCapabilities.apple.contextSize.toLocaleString()}-token context
                </span>
              )}
              {localLlmCapabilities.apple.osVersion && (
                <span className="rounded bg-bg-tertiary px-1.5 py-0.5 text-xs text-text-tertiary">
                  macOS {localLlmCapabilities.apple.osVersion}
                </span>
              )}
            </div>
          </div>
        )}

        <div className="space-y-3">
          <label className="block text-sm text-text-secondary">Local model servers</label>
          <p className="text-xs text-text-tertiary">
            Endpoint and model are stored per server, so you can point Ollama at a remote host (a
            DGX Spark cluster, a LAN box) while keeping LM Studio local — or vice versa. Leave an
            endpoint empty to use the provider&apos;s localhost default.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <Field
              label="Ollama endpoint"
              value={settings.ollamaEndpoint ?? ''}
              onChange={(value) => draft.update('ollamaEndpoint', value)}
              placeholder="http://127.0.0.1:11434/v1"
              saveKey="ollamaEndpoint"
            />
            <Field
              label="Ollama model (optional)"
              value={settings.ollamaModel ?? ''}
              onChange={(value) => draft.update('ollamaModel', value)}
              placeholder="Use the first loaded model"
              saveKey="ollamaModel"
            />
            <Field
              label="LM Studio endpoint"
              value={settings.lmStudioEndpoint ?? ''}
              onChange={(value) => draft.update('lmStudioEndpoint', value)}
              placeholder="http://127.0.0.1:1234/v1"
              saveKey="lmStudioEndpoint"
            />
            <Field
              label="LM Studio model (optional)"
              value={settings.lmStudioModel ?? ''}
              onChange={(value) => draft.update('lmStudioModel', value)}
              placeholder="Use the first loaded model"
              saveKey="lmStudioModel"
            />
          </div>
        </div>
        <p className="text-xs text-text-tertiary">
          Apple Intelligence is offered only on macOS. Ollama and LM Studio work on any supported
          desktop platform. Repository work, tools, code edits, and long-context tasks stay on the
          configured backend.
        </p>
        <TestButton
          status={localLlmStatus}
          onClick={testLocalLlm}
          label="Save and test connection"
        />
      </SettingsPanel>
    </>
  );
}
