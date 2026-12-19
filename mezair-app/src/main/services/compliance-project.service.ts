import { app, dialog, shell } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ComplianceAction,
  ComplianceEvidence,
  ComplianceProject,
} from '../../shared/compliance-project.js';
import { assertSecretStorageReady, decryptSecretStrict, encryptSecret } from './auth.service.js';
import { connectThroughBrowser } from './compliance-connect.service.js';
import { getSettings } from './settings.service.js';
import { getWorkspace } from './workspace.service.js';

const origin =
  process.env.MEZAIR_DEPLOYMENT_ENV === 'production'
    ? 'https://mezair.dev'
    : 'https://staging.mezair.dev';
const endpoint = origin + '/api/compliance/desktop';
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const pending = new Map<string, AbortController>();

function credentialPath(workspaceId: string) {
  if (
    !workspaceId ||
    typeof workspaceId !== 'string' ||
    workspaceId !== getSettings().activeWorkspaceId
  )
    throw new Error('Select the active workspace first.');
  const key = createHash('sha256')
    .update(origin + '/' + workspaceId)
    .digest('hex');
  return join(app.getPath('userData'), 'compliance-' + key + '.enc');
}

interface Connection {
  token: string;
  repoIds: string[];
}
function saved(path: string): Connection | null {
  if (!existsSync(path)) return null;
  assertSecretStorageReady();
  const value = decryptSecretStrict(readFileSync(path));
  if (!value) throw new Error('Reconnect this project.');
  if (value.startsWith('mc_')) return { token: value, repoIds: [] };
  const binding = JSON.parse(value) as Connection;
  if (!/^md_[\w-]{43}$/.test(binding.token) || !Array.isArray(binding.repoIds))
    throw new Error('Reconnect this project.');
  return binding;
}

function store(path: string, connection: Connection) {
  const tmp = path + '.' + randomUUID();
  try {
    const value = connection.token.startsWith('mc_')
      ? connection.token
      : JSON.stringify(connection);
    writeFileSync(tmp, encryptSecret(value), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function required(workspaceId: string, repoId?: string) {
  const connection = saved(credentialPath(workspaceId));
  if (!connection) throw new Error('Connect a Compliance project first.');
  if (
    repoId !== undefined &&
    (!connection.repoIds.includes(repoId) ||
      !getWorkspace(workspaceId).repos.some((repo) => repo.id === repoId))
  )
    throw new Error('Link this repository to the project in Compliance first.');
  return connection;
}

async function request(token: string, input?: object, method = input ? 'POST' : 'GET') {
  if (typeof token !== 'string' || !/^m[cd]_[\w-]{43}$/.test(token))
    throw new Error('Enter a project token from Mezair Compliance.');
  const body = input && JSON.stringify(input);
  if (body && Buffer.byteLength(body) > 65536)
    throw new Error('Use a smaller update, under 64 KB.');
  const response = await fetch(endpoint, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body,
  }).catch(() => {
    throw new Error('Could not reach Mezair Compliance. Try again.');
  });
  if (response.status === 401 || response.status === 403)
    throw new Error('Check your subscription and project access, then reconnect.');
  if (response.status === 409)
    throw new Error('This revision or audit changed. Refresh the project before trying again.');
  if (response.status === 429) throw new Error('Too many requests. Wait a minute and try again.');
  if (!response.ok) throw new Error('Compliance request failed. Check your input and try again.');
  return response;
}

async function json(token: string, input?: object) {
  const response = await request(token, input);
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw new Error('Unexpected Compliance response.');
  return response.json();
}

async function loadProject(connection: Connection) {
  const project = (await json(connection.token)) as ComplianceProject;
  if (!uuid.test(project?.id) || typeof project.name !== 'string' || !Array.isArray(project.packs))
    throw new Error('Invalid Compliance project.');
  if (connection.token.startsWith('md_')) project.linkedRepoIds = [...connection.repoIds];
  return project;
}

async function revoke(token?: string) {
  if (token?.startsWith('md_')) await request(token, undefined, 'DELETE');
}

export async function complianceProject(
  workspaceId: string,
  token?: string,
): Promise<ComplianceProject | null> {
  const path = credentialPath(workspaceId);
  const previous = saved(path);
  if (token !== undefined && (typeof token !== 'string' || !/^mc_[\w-]{43}$/.test(token)))
    throw new Error('Enter a project token from Mezair Compliance.');
  const connection = token === undefined ? previous : { token, repoIds: [] };
  if (!connection) return null;
  assertSecretStorageReady();
  const project = await loadProject(connection);
  if (saved(credentialPath(workspaceId))?.token !== previous?.token)
    throw new Error('Project changed. Refresh Compliance.');
  if (token !== undefined) {
    store(path, connection);
    void revoke(previous?.token).catch(() => undefined);
  }
  return project;
}

export function cancelComplianceConnection(workspaceId: string) {
  pending.get(workspaceId)?.abort();
}

export async function connectComplianceProject(workspaceId: string) {
  const path = credentialPath(workspaceId);
  assertSecretStorageReady();
  const previous = saved(path);
  cancelComplianceConnection(workspaceId);
  const controller = new AbortController();
  pending.set(workspaceId, controller);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60000)]);
  let token: string | undefined;
  try {
    token = await connectThroughBrowser(origin, signal);
    const connection = { token, repoIds: [] };
    const project = await loadProject(connection);
    signal.throwIfAborted();
    if (saved(credentialPath(workspaceId))?.token !== previous?.token)
      throw new Error('Project changed. Start again.');
    store(path, connection);
    void revoke(previous?.token).catch(() => undefined);
    return project;
  } catch (error) {
    void revoke(token).catch(() => undefined);
    throw error;
  } finally {
    if (pending.get(workspaceId) === controller) pending.delete(workspaceId);
  }
}

export async function disconnectComplianceProject(workspaceId: string) {
  cancelComplianceConnection(workspaceId);
  const path = credentialPath(workspaceId);
  const previous = saved(path);
  rmSync(path, { force: true });
  try {
    await revoke(previous?.token);
  } catch {
    throw new Error(
      'Disconnected locally. Revoke Desktop access on the project page to end the remote session.',
    );
  }
}

export function linkedComplianceRepos(workspaceId: string) {
  return required(workspaceId).repoIds;
}

export function setComplianceRepos(workspaceId: string, repoIds: string[]) {
  const connection = required(workspaceId);
  const valid = new Set(getWorkspace(workspaceId).repos.map((repo) => repo.id));
  if (
    !connection.token.startsWith('md_') ||
    !Array.isArray(repoIds) ||
    !repoIds.every((id) => valid.has(id))
  )
    throw new Error('Choose repositories from this workspace.');
  store(credentialPath(workspaceId), { ...connection, repoIds: [...new Set(repoIds)] });
}

export async function scopedComplianceProject(workspaceId: string, repoId: string) {
  const connection = required(workspaceId, repoId);
  const project = await loadProject(connection);
  if (required(workspaceId, repoId).token !== connection.token)
    throw new Error('The project connection changed.');
  return project;
}

export async function submitComplianceEvidence(
  workspaceId: string,
  input: ComplianceEvidence,
  repoId?: string,
) {
  const { token } = required(workspaceId, repoId);
  if (
    !input ||
    !uuid.test(input.projectId) ||
    !uuid.test(input.idempotencyKey) ||
    typeof input.sourceLabel !== 'string' ||
    input.sourceLabel.length > 300 ||
    !input.sourceLabel.trim() ||
    typeof input.fact !== 'string' ||
    input.fact.length > 2000 ||
    input.fact.trim().length < 3
  )
    throw new Error('A connected project, source and decision are required.');
  const { projectId, idempotencyKey, sourceLabel, fact } = input;
  const result = (await json(token, {
    ...(token.startsWith('md_') ? { action: 'evidence' } : {}),
    projectId,
    idempotencyKey,
    sourceLabel,
    fact,
  })) as { eventId: string };
  if (!uuid.test(result?.eventId)) throw new Error('Could not confirm the evidence was recorded.');
}

export async function complianceAction(
  workspaceId: string,
  input: ComplianceAction,
  repoId?: string,
) {
  if (
    !input ||
    !uuid.test(input.projectId) ||
    ![
      'patch',
      'review',
      'startAudit',
      'completeAudit',
      'finding',
      'reviewFinding',
      'promote',
    ].includes(input.action)
  )
    throw new Error('Invalid Compliance action.');
  await json(required(workspaceId, repoId).token, input);
}

export async function exportCompliancePack(
  workspaceId: string,
  projectId: string,
  packId: string,
  revision: number,
) {
  if (
    !uuid.test(projectId) ||
    !uuid.test(packId) ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    throw new Error('Invalid Compliance pack revision.');
  const connection = required(workspaceId);
  const result = await dialog.showSaveDialog({
    title: 'Export Compliance pack',
    defaultPath: 'compliance-pack-r' + revision + '.pdf',
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePath) return false;
  if (required(workspaceId).token !== connection.token)
    throw new Error('Project changed. Refresh Compliance.');
  const response = await request(connection.token, {
    action: 'export',
    projectId,
    packId,
    revision,
  });
  if (response.headers.get('content-type') !== 'application/pdf')
    throw new Error('Unexpected PDF response.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (
    bytes.length > 16 * 1024 * 1024 ||
    bytes.subarray(0, 5).toString() !== '%PDF-' ||
    createHash('sha256').update(bytes).digest('hex') !== response.headers.get('x-content-sha256')
  )
    throw new Error('Incomplete PDF. Export the pack again.');
  if (required(workspaceId).token !== connection.token)
    throw new Error('Project changed. Refresh Compliance.');
  await writeFile(result.filePath, bytes, { mode: 0o600 });
  return true;
}

export function openCompliance(destination: 'projects' | 'billing' | 'audit', projectId?: string) {
  if (destination === 'billing') return shell.openExternal(origin + '/account/billing#compliance');
  if (destination === 'audit') return shell.openExternal(origin + '/compliance/audit');
  if (projectId !== undefined && !uuid.test(projectId)) throw new Error('Invalid project.');
  return shell.openExternal(origin + '/compliance/projects' + (projectId ? '/' + projectId : ''));
}
