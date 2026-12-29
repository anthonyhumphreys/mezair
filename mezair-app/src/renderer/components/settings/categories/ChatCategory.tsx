import type { AgentProvider, ChatBusyEnterAction } from '../../../../shared/types';
import { supportsThreadAssist } from '../../../../shared/types';
import { DEFAULT_MODEL_PICKER_PREFERENCES } from '../../../../shared/model-picker';
import { SegmentedControl } from '../../ui';
import { AGENT_PROVIDER_OPTIONS } from '../agent-provider-options';
import { ModelPickerPreferencesEditor } from '../ModelPickerPreferencesEditor';
import { useSettingsContext } from '../SettingsContext';
import { ButtonGrid, ProviderButton, SettingsPanel } from '../settings-ui';
import { useProviderCatalog } from '../useProviderCatalog';

export function ChatCategory() {
  const { draft } = useSettingsContext();
  const { settings } = draft;
  const {
    provider,
    enabledProviders,
    selectedModelId,
    modelOptions,
    modelsFor,
    localLlmCapabilities,
  } = useProviderCatalog(settings);
  const assistProvider = settings.threadAssistProvider ?? 'off';
  const assistAgentProvider = AGENT_PROVIDER_OPTIONS.some((option) => option.id === assistProvider)
    ? (assistProvider as AgentProvider)
    : null;
  const assistTarget = assistProvider === 'configured' ? provider : assistAgentProvider;
  const assistUnsupported = assistTarget !== null && !supportsThreadAssist(assistTarget);
  const assistModelOptions = assistAgentProvider
    ? modelsFor(assistAgentProvider, settings.threadAssistModel || null)
    : [];

  return (
    <>
      <SettingsPanel
        panelId="composer-enter"
        title="Sending while an agent works"
        description="What Enter does in the composer during a running turn. Shift+Enter always adds a line, and Escape stops the run."
        saveKeys={['chatBusyEnter']}
        autosave
      >
        <SegmentedControl<ChatBusyEnterAction>
          label="Enter while an agent is working"
          value={settings.chatBusyEnter ?? 'guide'}
          onChange={(value) => draft.update('chatBusyEnter', value)}
          options={[
            {
              value: 'guide',
              label: 'Guide now',
              title: 'Enter steers the running turn; ⌘/Ctrl+Enter queues',
            },
            {
              value: 'queue',
              label: 'Queue next',
              title: 'Enter queues for after this turn; ⌘/Ctrl+Enter guides',
            },
            { value: 'newline', label: 'New line', title: 'Enter adds a line; ⌘/Ctrl+Enter sends' },
          ]}
        />
        <p className="text-xs text-text-tertiary">
          {settings.chatBusyEnter === 'newline'
            ? 'Enter adds a new line. ⌘/Ctrl+Enter sends with the mode selected on the send button.'
            : 'This is the initial action. Enter follows the send button if you change it. ⌘/Ctrl+Enter switches between guiding and queuing for this message.'}
        </p>
      </SettingsPanel>

      <SettingsPanel
        panelId="model-picker"
        title="Model picker"
        description="Choose what the simple picker in chat shows."
        saveKeys={['modelPicker']}
        autosave
      >
        <ModelPickerPreferencesEditor
          preferences={settings.modelPicker ?? DEFAULT_MODEL_PICKER_PREFERENCES}
          options={modelOptions}
          provider={provider}
          model={selectedModelId}
          onChange={(preferences) => draft.update('modelPicker', preferences)}
        />
      </SettingsPanel>

      <SettingsPanel
        panelId="thread-assist"
        title="Chat titles and summaries"
        description="Name each chat and keep a one-line summary under it in the sidebar."
        saveKeys={['threadAssistProvider', 'threadAssistModel']}
        autosave
      >
        <ButtonGrid>
          <ProviderButton
            label="Off"
            description="Keep first-message titles"
            active={assistProvider === 'off'}
            onClick={() => draft.update('threadAssistProvider', 'off')}
          />
          <ProviderButton
            label="Main agent"
            description="Use your default model"
            active={assistProvider === 'configured'}
            onClick={() => draft.update('threadAssistProvider', 'configured')}
          />
          {localLlmCapabilities?.providers.includes('apple') && (
            <ProviderButton
              label="Apple Intelligence"
              description="On-device, free and private"
              active={assistProvider === 'apple'}
              onClick={() => draft.update('threadAssistProvider', 'apple')}
            />
          )}
          {AGENT_PROVIDER_OPTIONS.filter(
            (option) => supportsThreadAssist(option.id) && enabledProviders.includes(option.id),
          ).map((option) => (
            <ProviderButton
              key={option.id}
              label={option.label}
              description={option.description}
              active={assistProvider === option.id}
              onClick={() => draft.update('threadAssistProvider', option.id)}
            />
          ))}
        </ButtonGrid>
        {assistUnsupported && (
          <p className="text-xs text-text-tertiary">
            Titles and summaries are paused because this provider can’t run without tools. Choose
            another provider above to generate titles.
          </p>
        )}
        {assistAgentProvider && !assistUnsupported && (
          <div className="space-y-1">
            <label className="block text-sm text-text-secondary">Model</label>
            <select
              value={settings.threadAssistModel ?? ''}
              onChange={(event) => draft.update('threadAssistModel', event.target.value)}
              className="w-full rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none focus:border-accent"
            >
              <option value="">Provider default</option>
              {assistModelOptions.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label} - {model.id}
                </option>
              ))}
            </select>
            <p className="text-xs text-text-tertiary">
              {assistModelOptions.length
                ? `${assistModelOptions.length} models detected for ${assistAgentProvider}.`
                : 'No model catalog detected — the provider default will be used.'}
            </p>
          </div>
        )}
        {(assistProvider === 'ollama' || assistProvider === 'lm-studio') && (
          <p className="text-xs text-text-tertiary">
            Currently using the legacy {assistProvider === 'ollama' ? 'Ollama' : 'LM Studio'} server
            selection. Pick a provider above to switch.
          </p>
        )}
        <p className="text-xs text-text-tertiary">
          Threads are refreshed periodically as turns complete. Renaming a thread manually locks its
          title so assistance never overwrites it.
        </p>
      </SettingsPanel>
    </>
  );
}
