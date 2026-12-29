import { access, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

// Provider CLIs can infer a project from Git in the launch directory. Never run from the
// app or workspace, even for probes. Fail closed if TMPDIR is inside a checkout.
export async function isolatedDirectory(): Promise<string> {
  const root = await realpath(tmpdir()).catch(() => '');
  if (!isAbsolute(root)) throw new Error('Choose a temporary directory outside a repository.');
  for (let dir = root; ; dir = dirname(dir)) {
    const clear = await access(join(dir, '.git')).then(
      () => false,
      (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
    );
    if (!clear) throw new Error('Choose a temporary directory outside a repository.');
    if (dirname(dir) === dir) break;
  }
  return mkdtemp(join(root, 'mezair-provider-'));
}

export async function removeDirectory(cwd: string): Promise<void> {
  await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
}
