import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  readFileSync,
  symlinkSync,
  linkSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkoutPatch, collectCloudPatches, observedCheck } from '../cloud-patch.service.js';
const upload = vi.hoisted(() => vi.fn());
vi.mock('../mesh-artifact.service.js', () => ({ uploadCloudPatch: upload }));
let root: string, base: string;
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const write = (path: string, text: string) => writeFileSync(join(root, path), text);

describe('cloud checkout review', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mezair-checkout-'));
    git('init', '--quiet');
    git('config', 'user.name', 'Tester');
    git('config', 'user.email', 'test@localhost');
    git('config', 'commit.gpgsign', 'false');
    write('old.txt', 'delete\n');
    write('code.ts', 'old\n');
    write('.gitignore', 'build/\nignored\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    base = git('rev-parse', 'HEAD');
    upload.mockReset();
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  it('returns a reusable patch without modifying HEAD or the working index', async () => {
    expect(await checkoutPatch(root, base)).toEqual({ files: 0, patch: '', partial: false });
    git('rm', 'old.txt');
    git('commit', '-qm', 'delete');
    write('code.ts', 'staged\n');
    git('add', 'code.ts');
    write('code.ts', 'final\n');
    write('new [test].txt', 'untracked\n');
    write('ignored', 'generated');
    const status = git('status', '--porcelain');
    const result = await checkoutPatch(root, base);
    expect(result).toMatchObject({ files: 3, partial: false });
    expect(result.patch).toContain('+final');
    expect(result.patch).not.toContain('generated');
    expect(git('status', '--porcelain')).toBe(status);
    expect(git('show', ':code.ts')).toBe('staged');
    git('reset', '--hard', base);
    rmSync(join(root, 'new [test].txt'));
    execFileSync('git', ['apply', '--check', '-'], { cwd: root, input: result.patch });
    execFileSync('git', ['apply', '-'], { cwd: root, input: result.patch });
    expect(readFileSync(join(root, 'code.ts'), 'utf8')).toBe('final\n');
    expect(existsSync(join(root, 'old.txt'))).toBe(false);
    expect(readFileSync(join(root, 'new [test].txt'), 'utf8')).toBe('untracked\n');
  });
  it('omits secrets, symlinks, hardlinks and oversize files and never calls checkout filters', async () => {
    write('secret.pem', 'example secret');
    write('.env.local', 'example secret');
    write('auth.json', 'example secret');
    write('good', 'ok');
    linkSync(join(root, 'secret.pem'), join(root, 'link'));
    symlinkSync(join(root, 'secret.pem'), join(root, 'alias'));
    write('huge', 'x'.repeat(1024 * 1024 + 1));
    write('.gitattributes', 'code.ts filter=external\n');
    git('config', 'filter.external.clean', 'touch should-not-run');
    write('code.ts', 'changed\n');
    const result = await checkoutPatch(root, base);
    expect(result.partial).toBe(true);
    expect(result.patch).not.toMatch(/example secret|alias|link|huge|auth\.json/);
    expect(result.patch).toContain('+changed');
    expect(existsSync(join(root, 'should-not-run'))).toBe(false);
    await expect(checkoutPatch(root, '--help')).rejects.toThrow();
  });
  it('never presents a failed publication as a complete patch', async () => {
    write('a', 'a');
    upload.mockRejectedValueOnce(new Error('unavailable'));
    const repos = [{ repositoryId: 'repo', path: root, commit: base }];
    expect(await collectCloudPatches('job', 'att', repos, () => false)).toMatchObject({
      patches: [{ files: 0, partial: true }],
    });
    upload.mockResolvedValueOnce('id');
    expect(await collectCloudPatches('job', 'att', repos, () => false)).toMatchObject({
      patches: [{ files: 1, partial: false, artifactId: 'id' }],
    });
    expect(await collectCloudPatches('job', 'att', repos, () => true)).toEqual({
      patches: [],
      omitted: 1,
    });
  });
  it('reports only the test runner and its observed exit status', () => {
    const observed = (command: string) =>
      observedCheck({ type: 'command_exec', command, exitCode: 1 });
    expect(observed("/bin/bash -lc 'pnpm test --token=secret'")).toEqual({
      runner: 'pnpm test',
      exitCode: 1,
    });
    expect(observed('npm test || true')).toBeUndefined();
    expect(observed('echo npm test')).toBeUndefined();
    expect(observedCheck({ type: 'command_exec', command: 'pnpm test' })).toBeUndefined();
  });
});
