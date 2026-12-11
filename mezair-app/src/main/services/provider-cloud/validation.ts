import {
  MAX_PROVIDER_TASK,
  type ProviderCloud,
  type ProviderCloudTask,
} from '../../../shared/provider-cloud.js';
import { scanForSecrets } from '../share-secret-scan.js';

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function requireProvider(value: unknown): ProviderCloud {
  if (value === 'codex' || value === 'devin' || value === 'claude') return value;
  throw new Error('Unsupported cloud provider.');
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}$/;

export function validSession(provider: ProviderCloud, id: unknown): id is string {
  if (typeof id !== 'string') return false;
  if (provider === 'codex') return UUID.test(id);
  if (provider === 'claude') return /^(?:session|cse)_[a-zA-Z0-9_-]{1,150}$/.test(id);
  return ID.test(id);
}

export function validateTask(value: unknown): ProviderCloudTask {
  if (!record(value)) throw new Error('Enter a task.');
  const provider = requireProvider(value.provider);
  const { prompt, sessionId, environmentId } = value;
  if (
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    prompt.length > MAX_PROVIDER_TASK ||
    prompt.includes('\0')
  )
    throw new Error('Enter a task of up to 16,000 characters.');
  if (sessionId !== undefined && !validSession(provider, sessionId)) {
    if (provider === 'codex') throw new Error('Enter a Codex Cloud thread UUID.');
    throw new Error('Enter a valid cloud session ID.');
  }
  if (provider === 'claude' && !sessionId)
    throw new Error('Enter an existing Claude cloud session ID.');
  if (
    environmentId !== undefined &&
    (provider !== 'codex' ||
      sessionId ||
      typeof environmentId !== 'string' ||
      !ID.test(environmentId))
  )
    throw new Error('Use a saved environment ID only for a new Codex Cloud thread.');
  if (scanForSecrets(prompt).length)
    throw new Error('This task appears to contain a secret. Remove it before sending.');
  return { provider, prompt, sessionId, environmentId };
}
