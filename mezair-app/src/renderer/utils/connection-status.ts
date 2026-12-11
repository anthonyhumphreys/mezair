import type { AppSettings } from '../../shared/types';
import type { MezairAPI } from '../../shared/ipc-api';
import { providerSetupHint } from '../../shared/provider-setup';
import { MODEL_PROVIDER_LABELS } from './model-picker';

export interface ConnectionStatus {
  id: 'provider' | 'work-items' | 'docs';
  label: string;
  settingsTarget: string;
  issue: string | null;
  summary: string;
}

type Checks = Pick<
  MezairAPI['settings'],
  'checkProviderSetup' | 'testWorkItemProviderConnection' | 'testDocsProviderConnection'
>;

export async function checkConfiguredConnections(
  settings: AppSettings,
  api: Checks,
): Promise<ConnectionStatus[]> {
  const provider = settings.llmProvider ?? 'codex';
  const primary = api.checkProviderSetup(provider).catch(() => 'unknown' as const);
  const checks: Promise<ConnectionStatus>[] = [
    primary.then((status) => ({
      id: 'provider' as const,
      label: MODEL_PROVIDER_LABELS[provider],
      settingsTarget:
        status === 'locked' ? 'privacy#credential-storage' : 'providers#agent-providers',
      issue: providerSetupHint(provider, status),
      summary:
        status === 'signed-in' ? 'Signed in' : status === 'installed' ? 'Installed' : 'Configured',
    })),
  ];
  const work = settings.workItemConnections?.find(
    (row) => row.id === settings.activeWorkItemConnectionId,
  );
  // Keep the existing automatic delivery checks limited to configured Azure and
  // Confluence connections. Never test a different integration by accident.
  if (
    (work?.provider ?? settings.workItemProvider) === 'ado' &&
    (work ?? settings).adoOrganizationUrl &&
    (work ?? settings).adoPat
  ) {
    checks.push(
      api
        .testWorkItemProviderConnection()
        .catch(() => ({ ok: false }))
        .then(({ ok }) => ({
          id: 'work-items' as const,
          label: 'Azure DevOps',
          settingsTarget: 'delivery#work-items',
          issue: ok ? null : 'Check the organization URL and access token.',
          summary: 'Connected',
        })),
    );
  }
  if (
    settings.docsProvider === 'confluence' &&
    settings.confluenceBaseUrl &&
    settings.confluencePat
  ) {
    checks.push(
      api
        .testDocsProviderConnection()
        .catch(() => ({ ok: false }))
        .then(({ ok }) => ({
          id: 'docs' as const,
          label: 'Confluence',
          settingsTarget: 'delivery#docs',
          issue: ok ? null : 'Check the Confluence URL and access token.',
          summary: 'Connected',
        })),
    );
  }
  return Promise.all(checks);
}
