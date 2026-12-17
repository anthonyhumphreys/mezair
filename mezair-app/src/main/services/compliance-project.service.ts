import { app, shell } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ComplianceEvidence, ComplianceProject } from '../../shared/compliance-project.js';
import { assertSecretStorageReady, decryptSecretStrict, encryptSecret } from './auth.service.js';
import { getSettings } from './settings.service.js';

const origin =
  process.env.MEZAIR_DEPLOYMENT_ENV === 'production'
    ? 'https://mezair.dev'
    : 'https://staging.mezair.dev';
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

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

function savedToken(path: string) {
  if (!existsSync(path)) return null;
  assertSecretStorageReady();
  const token = decryptSecretStrict(readFileSync(path));
  if (!token) throw new Error('Reconnect this project with a new token.');
  return token;
}

async function request(token: string, evidence?: ComplianceEvidence) {
  if (typeof token !== 'string' || !/^mc_[\w-]{43}$/.test(token))
    throw new Error('Enter a project token from Mezair Compliance.');
  const response = await fetch(origin + '/api/compliance/desktop', {
    method: evidence ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: evidence && JSON.stringify(evidence),
  }).catch(() => {
    throw new Error('Could not reach Mezair Compliance. Try again.');
  });
  if (response.status === 401 || response.status === 403)
    throw new Error('Check your subscription and project access, or create a new token.');
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json'))
    throw new Error('Compliance request failed. Check your input and try again.');
  return response.json();
}

export async function complianceProject(
  workspaceId: string,
  token?: string,
): Promise<ComplianceProject | null> {
  const path = credentialPath(workspaceId);
  const credential = token === undefined ? savedToken(path) : token;
  if (credential === null) return null;
  assertSecretStorageReady();
  const project = await request(credential);
  if (!uuid.test(project?.id) || typeof project.name !== 'string' || !Array.isArray(project.packs))
    throw new Error('Invalid Compliance project.');
  if (token !== undefined) {
    writeFileSync(credentialPath(workspaceId), encryptSecret(credential), { mode: 0o600 });
  }
  return project;
}

export function disconnectComplianceProject(workspaceId: string) {
  rmSync(credentialPath(workspaceId), { force: true });
}

export async function submitComplianceEvidence(workspaceId: string, input: ComplianceEvidence) {
  const token = savedToken(credentialPath(workspaceId));
  if (
    !token ||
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
  const result = await request(token, { projectId, idempotencyKey, sourceLabel, fact });
  if (!uuid.test(result?.eventId)) throw new Error('Could not confirm the evidence was recorded.');
}

export function openCompliance(destination: 'projects' | 'billing' | 'audit', projectId?: string) {
  if (destination === 'billing') return shell.openExternal(origin + '/account/billing#compliance');
  if (destination === 'audit') return shell.openExternal(origin + '/compliance/audit');
  if (projectId !== undefined && !uuid.test(projectId)) throw new Error('Invalid project.');
  return shell.openExternal(origin + '/compliance/projects' + (projectId ? '/' + projectId : ''));
}
