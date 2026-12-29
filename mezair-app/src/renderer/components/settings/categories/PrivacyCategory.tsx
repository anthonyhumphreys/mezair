import { useEffect, useState } from 'react';
import type { AutomationDaemonStatus } from '../../../../shared/types';
import { ShieldCheck } from 'lucide-react';
import { useSettingsContext } from '../SettingsContext';
import { SettingsPanel } from '../settings-ui';
import { CredentialStoragePanel } from '../CredentialStoragePanel';
import { SetupPanel } from '../SetupPanel';

export function PrivacyCategory() {
  const { draft } = useSettingsContext();

  return (
    <>
      <BackgroundWorkPanel />
      <CredentialStoragePanel />
      <SettingsPanel
        panelId="telemetry"
        title="Help improve Mezair"
        description="Choose whether to share crash reports or anonymous usage statistics."
        saveKeys={['telemetryEnabled', 'usageStatisticsEnabled']}
        autosave
      >
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-bg-primary p-4 transition-colors hover:bg-bg-tertiary">
          <input
            type="checkbox"
            checked={draft.settings.telemetryEnabled ?? false}
            onChange={(event) => draft.update('telemetryEnabled', event.target.checked)}
            className="mt-1 h-4 w-4 accent-accent"
          />
          <span className="min-w-0">
            <span className="flex items-center gap-2 text-sm font-medium text-text-primary">
              <ShieldCheck size={15} className="text-accent" />
              Send crash reports
            </span>
            <span className="mt-1 block text-sm leading-relaxed text-text-secondary">
              Sends error stack traces, the Mezair version, and operating-system details to Sentry.
              Reports do not include screenshots, interaction history, or attached repository files.
            </span>
          </span>
        </label>
        <p className="text-xs leading-relaxed text-text-tertiary">
          Off by default. Restart Mezair for a change to take effect. Error stack traces may contain
          local file paths.
        </p>
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-bg-primary p-4 transition-colors hover:bg-bg-tertiary">
          <input
            type="checkbox"
            checked={draft.settings.usageStatisticsEnabled ?? false}
            onChange={(event) => draft.update('usageStatisticsEnabled', event.target.checked)}
            className="mt-1 h-4 w-4 accent-accent"
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-text-primary">
              Share anonymous usage statistics
            </span>
            <span className="mt-1 block text-sm leading-relaxed text-text-secondary">
              Sends app launches and feature event counts, the Mezair version, platform, and
              processor architecture to PostHog in the EU. No prompts, code, repository names, file
              paths, credentials, or account details are sent. No session recordings.
            </span>
          </span>
        </label>
        <p className="text-xs leading-relaxed text-text-tertiary">
          Off by default and separate from crash reporting. Changes take effect immediately. A fresh
          random identifier is used each time Mezair starts; it is never linked to your account.
        </p>
      </SettingsPanel>
      <SetupPanel />
    </>
  );
}

function BackgroundWorkPanel() {
  const [status, setStatus] = useState<AutomationDaemonStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const refresh = () => {
      window.mezair.automations
        .getDaemonStatus()
        .then(setStatus)
        .catch((err) => setError(String(err)));
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  async function change(enabled: boolean) {
    setBusy(true);
    setError('');
    try {
      setStatus(await window.mezair.automations.setBackgroundWork(enabled));
    } catch (err) {
      setError(String(err));
      setStatus(await window.mezair.automations.getDaemonStatus());
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsPanel
      panelId="background-work"
      title="Background work"
      description="Applies to all workspaces on this device. Changes take effect immediately."
    >
      <label className="flex items-start gap-3 rounded-lg border border-border bg-bg-primary p-4">
        <input
          type="checkbox"
          disabled={busy || !status?.supported}
          checked={status?.enabled ?? false}
          onChange={(event) => void change(event.target.checked)}
          className="mt-1 h-4 w-4 accent-accent"
        />
        <span>
          <span className="block text-sm font-medium text-text-primary">Allow background work</span>
          <span className="mt-1 block text-sm leading-relaxed text-text-secondary">
            Watchtower, scheduled Dojo reviews and active factories can run after you quit. When
            needed, the service starts at login and restarts automatically. Turning this off stops
            the service and can interrupt runs. Manual runs remain available.
          </span>
        </span>
      </label>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <span role="status" className="text-text-secondary">
          {!status
            ? 'Checking…'
            : !status.supported
              ? (status.lastError ?? 'Unavailable on this device')
              : status.loaded
                ? 'Service running'
                : status.enabled
                  ? 'Allowed · service idle'
                  : 'Background work off'}
        </span>
        {status?.supported && (
          <button
            type="button"
            disabled={busy}
            className="rounded-md border border-border px-3 py-1.5 text-text-secondary hover:text-text-primary"
            onClick={() => void window.mezair.automations.quitAndStop()}
          >
            Quit Mezair and turn off background work
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
    </SettingsPanel>
  );
}
