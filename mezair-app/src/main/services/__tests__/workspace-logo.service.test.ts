import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findWorkspaceLogos } from '../workspace-logo.service.js';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>';
const url = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'workspace-logo-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('workspace logo discovery', () => {
  it('prefers favicons and bounds fallback candidates', async () => {
    const dir = join(root, 'public');
    await mkdir(dir);
    await Promise.all(
      ['logo.svg', 'favicon.svg', 'icon.svg', 'favicon.ico'].map((name) =>
        writeFile(join(dir, name), name === 'favicon.ico' ? Buffer.from([0, 0, 1, 0, 1, 0]) : svg),
      ),
    );
    expect(await findWorkspaceLogos([root])).toEqual([
      url,
      'data:image/x-icon;base64,AAABAAEA',
      url,
    ]);
  });

  it('continues to a later checkout after missing, empty or oversized files', async () => {
    await writeFile(join(root, 'favicon.png'), Buffer.alloc(256 * 1024 + 1));
    await writeFile(join(root, 'logo.svg'), '');
    const second = join(root, 'second');
    await mkdir(join(second, 'src/app'), { recursive: true });
    await writeFile(join(second, 'src/app/icon.svg'), svg);
    expect(await findWorkspaceLogos([join(root, 'missing'), root, second])).toEqual([url]);
  });

  it('finds project-branded assets in a monorepo and skips non-image files', async () => {
    const repo = join(root, 'sample');
    const dir = join(repo, 'sample-website/public');
    await mkdir(dir, { recursive: true });
    await writeFile(join(repo, 'favicon.ico'), 'unrelated text');
    await writeFile(join(dir, 'sample-logo.svg'), svg);
    expect(await findWorkspaceLogos([repo])).toEqual([url]);
  });

  it('ignores linked files, linked directories and unrelated nested assets', async () => {
    const repo = join(root, 'repo');
    await mkdir(join(repo, 'other'), { recursive: true });
    await writeFile(join(root, 'logo.svg'), svg);
    await writeFile(join(repo, 'other/logo.svg'), svg);
    await symlink(join(root, 'logo.svg'), join(repo, 'favicon.svg'));
    await symlink(root, join(repo, 'public'), 'junction');
    expect(await findWorkspaceLogos([repo])).toEqual([]);
  });
});
