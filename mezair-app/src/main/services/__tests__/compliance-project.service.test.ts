import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  complianceProject,
  disconnectComplianceProject,
  submitComplianceEvidence,
} from '../compliance-project.service';

let directory: string;
vi.mock('electron', () => ({ app: { getPath: () => directory } }));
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
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true });
});

describe('Compliance project connections', () => {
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
