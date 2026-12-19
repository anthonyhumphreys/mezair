import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import {
  complianceProject,
  connectComplianceProject,
  cancelComplianceConnection,
  scopedComplianceProject,
  setComplianceRepos,
  exportCompliancePack,
  disconnectComplianceProject,
  submitComplianceEvidence,
} from '../compliance-project.service';

let directory: string;
const openExternal = vi.fn();
const showSaveDialog = vi.fn();
vi.mock('electron', () => ({
  app: { getPath: () => directory },
  shell: { openExternal: (url: string) => openExternal(url) },
  dialog: { showSaveDialog: () => showSaveDialog() },
}));
vi.mock('../workspace.service.js', () => ({ getWorkspace: () => ({ repos: [{ id: 'owned' }] }) }));
vi.mock('../settings.service.js', () => ({ getSettings: () => ({ activeWorkspaceId: 'active' }) }));
vi.mock('../auth.service.js', () => ({
  assertSecretStorageReady: vi.fn(),
  encryptSecret: (value: string) => Buffer.from(value).reverse(),
  decryptSecretStrict: (value: Buffer) => value.reverse().toString(),
}));

const token = 'mc_' + 'A'.repeat(43);
const project = { id: randomUUID(), name: 'Demo', packs: [] };
const request = vi.fn();

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'compliance-test-'));
  vi.stubGlobal('fetch', request.mockReset());
  openExternal.mockReset().mockResolvedValue(undefined);
  showSaveDialog.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true });
});

async function callback(url: URL, state: string, host?: string) {
  const port = Number(url.searchParams.get('port'));
  return new Promise<number | undefined>((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/compliance/callback?state=' + state + '&code=' + 'k'.repeat(43),
        headers: host ? { Host: host } : {},
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('Compliance project connections', () => {
  it('accepts only its own loopback state, exchanges a verifier and scopes credentials to linked repositories', async () => {
    const connecting = connectComplianceProject('active');
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalled());
    const url = new URL(openExternal.mock.calls[0][0]);
    expect(url.pathname).toBe('/compliance/connect');
    expect(url.searchParams.has('verifier')).toBe(false);
    const state = url.searchParams.get('state')!;
    expect(await callback(url, 'wrong')).toBe(400);
    expect(await callback(url, state, 'example.test')).toBe(400);
    expect(request).not.toHaveBeenCalled();
    const desktop = 'md_' + 'd'.repeat(43);
    request
      .mockResolvedValueOnce(Response.json({ token: desktop }))
      .mockResolvedValueOnce(Response.json(project));
    expect(await callback(url, state)).toBe(200);
    expect(await connecting).toEqual({ ...project, linkedRepoIds: [] });
    const exchange = JSON.parse(request.mock.calls[0][1].body);
    expect(createHash('sha256').update(exchange.verifier).digest('base64url')).toBe(
      url.searchParams.get('challenge'),
    );
    expect(JSON.stringify(project)).not.toContain(desktop);
    expect(() => setComplianceRepos('active', ['other'])).toThrow('workspace');
    await expect(scopedComplianceProject('active', 'owned')).rejects.toThrow('Link');
    setComplianceRepos('active', ['owned']);
    request.mockResolvedValueOnce(Response.json(project));
    expect(await scopedComplianceProject('active', 'owned')).toMatchObject({
      linkedRepoIds: ['owned'],
    });
    expect(request.mock.calls.at(-1)?.[1].body).toBeUndefined();
    setComplianceRepos('active', []);
    await expect(scopedComplianceProject('active', 'owned')).rejects.toThrow('Link');
    showSaveDialog.mockResolvedValue({ filePath: join(directory, 'pack.pdf'), canceled: false });
    request.mockResolvedValueOnce(
      new Response('%PDF-invalid', { headers: { 'content-type': 'application/pdf' } }),
    );
    await expect(exportCompliancePack('active', project.id, randomUUID(), 1)).rejects.toThrow(
      'Incomplete PDF',
    );
    expect(readdirSync(directory)).not.toContain('pack.pdf');
    request.mockResolvedValueOnce(Response.json({ revoked: true }));
    await disconnectComplianceProject('active');
    expect(request.mock.calls.at(-1)?.[1].method).toBe('DELETE');
    expect(readdirSync(directory)).toEqual([]);
  });
  it('cancels a pending sign-in without saving a credential', async () => {
    const connecting = connectComplianceProject('active');
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalled());
    cancelComplianceConnection('active');
    await expect(connecting).rejects.toThrow('cancelled');
    expect(readdirSync(directory)).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  it('does not persist rejected credentials or use other workspaces', async () => {
    await expect(complianceProject('other', token)).rejects.toThrow('workspace');
    await expect(complianceProject('active', 'bad')).rejects.toThrow('project token');
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(new Response('', { status: 403 }));
    await expect(complianceProject('active', token)).rejects.toThrow('subscription');
    expect(await complianceProject('active')).toBeNull();
  });

  it('saves an encrypted token and sends only the reviewed fields to the fixed site', async () => {
    request.mockResolvedValueOnce(Response.json(project));
    expect(await complianceProject('active', token)).toEqual(project);
    expect(readFileSync(join(directory, readdirSync(directory)[0])).includes(token)).toBe(false);
    const evidence = {
      projectId: project.id,
      idempotencyKey: randomUUID(),
      sourceLabel: 'ADR',
      fact: 'Use Postgres',
    };
    const input = { ...evidence, extra: 'private notes' };
    request.mockResolvedValueOnce(Response.json({ eventId: randomUUID() }));
    await submitComplianceEvidence('active', input);
    expect(request).toHaveBeenLastCalledWith(
      expect.stringMatching(/^https:\/\/(staging\.)?mezair\.dev\/api\/compliance\/desktop$/),
      expect.objectContaining({
        redirect: 'error',
        method: 'POST',
        body: JSON.stringify(evidence),
        headers: expect.objectContaining({ Authorization: 'Bearer ' + token }),
      }),
    );
    disconnectComplianceProject('active');
    expect(await complianceProject('active')).toBeNull();
  });
});
