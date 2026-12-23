import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cloudRepoPath,
  packCommit,
  unpackCommit,
  receiveCheckout,
  reviewCloudCheckout,
  serveCheckout,
} from '../cloud-checkout.service';
import type { checkoutChannel, CheckoutFrame } from '../cloud-live.service';

vi.mock('../cloud-live.service.js', () => ({ checkoutChannel: vi.fn() }));
const lookup = vi.hoisted(() => vi.fn());
vi.mock('../../db/database.js', () => ({ getDb: () => ({ prepare: () => ({ get: lookup }) }) }));

let root: string, src: string, target: string, base: string;
const git = (dir: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, stdio: 'pipe', encoding: 'utf8' },
  ).trim();
const connection = { attempt: { jobId: 'job', id: 'attempt', fence: 1 }, context: () => null };
type Options = Parameters<typeof checkoutChannel>[0];
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'mezair-commits-')));
  src = join(root, 'source');
  target = join(root, 'worker');
  mkdirSync(src);
  git(src, 'init', '--template=');
  writeFileSync(join(src, 'file'), 'first');
  git(src, 'add', 'file');
  git(src, 'commit', '-m', 'parent');
  base = git(src, 'rev-parse', 'HEAD');
  lookup.mockReturnValue({ path: src });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('managed checkout', () => {
  it('transfers a pinned snapshot with unchanged and executable blobs and no other refs, dirty files or credentials', async () => {
    git(src, 'remote', 'add', 'origin', 'https://example.test/project');
    const dir = join(src, 'sub');
    mkdirSync(dir);
    const script = join(dir, 'a b.sh');
    writeFileSync(script, 'echo ok\n');
    git(src, 'add', '.');
    git(src, 'update-index', '--chmod=+x', 'sub/a b.sh');
    git(src, 'commit', '-m', 'chosen');
    const pin = { repositoryId: '../../repo', commit: git(src, 'rev-parse', 'HEAD') };
    writeFileSync(script, 'secret');
    writeFileSync(join(src, 'uncommitted'), 'private');
    const pack = await packCommit(src, pin.commit);
    await unpackCommit(target, pin, pack);
    const dir2 = cloudRepoPath(target, pin.repositoryId);
    expect(readFileSync(join(dir2, 'file'), 'utf8')).toBe('first');
    expect(readFileSync(join(dir2, 'sub', 'a b.sh'), 'utf8')).toBe('echo ok\n');
    expect(git(dir2, 'ls-files', '-s', 'sub/a b.sh')).toMatch(/^100755 /);
    expect(git(dir2, 'rev-parse', 'HEAD')).toBe(pin.commit);
    expect(git(dir2, 'rev-list', '--all')).toBe(pin.commit);
    expect(git(dir2, 'remote')).toBe('');
    expect(() => git(dir2, 'cat-file', '-e', base)).toThrow();
    expect(existsSync(join(dir2, 'uncommitted'))).toBe(false);
    await expect(unpackCommit(target, pin, pack)).rejects.toThrow();
    expect(git(dir2, 'rev-parse', 'HEAD')).toBe(pin.commit);
  });
  it('rejects an invalid pin, a different pack and damaged data without leaving a partial checkout', async () => {
    const pack = await packCommit(src, base);
    await expect(packCommit(src, 'HEAD')).rejects.toThrow();
    const pin = { repositoryId: 'repo', commit: 'a'.repeat(40) };
    await expect(unpackCommit(target, pin, pack)).rejects.toThrow();
    await expect(
      unpackCommit(target, { ...pin, commit: base }, pack.subarray(1)),
    ).rejects.toThrow();
    expect(existsSync(cloudRepoPath(target, 'repo'))).toBe(false);
    rmSync(target, { recursive: true });
    symlinkSync(src, target, 'junction');
    await expect(unpackCommit(target, { ...pin, commit: base }, pack)).rejects.toThrow();
    expect(existsSync(cloudRepoPath(src, 'repo'))).toBe(false);
  });
  it('rejects excessive workspaces and submodules before allocation', async () => {
    await expect(
      reviewCloudCheckout('w', Array(13).fill({ repositoryId: 'p', commit: base })),
    ).rejects.toThrow('12 repositories');
    git(src, 'update-index', '--add', '--cacheinfo', '160000,' + base + ',child');
    git(src, 'commit', '-m', 'link');
    await expect(
      reviewCloudCheckout('w', [{ repositoryId: 'p', commit: git(src, 'rev-parse', 'HEAD') }]),
    ).rejects.toThrow('submodules');
  });
  it('restarts the interrupted window and transfers multiple repositories in order', async () => {
    writeFileSync(join(src, 'bytes'), randomBytes(350000));
    git(src, 'add', 'bytes');
    git(src, 'commit', '-m', 'large');
    const pins = [
      { repositoryId: 'one', commit: git(src, 'rev-parse', 'HEAD') },
      { repositoryId: 'two', commit: base },
    ];
    await reviewCloudCheckout('w', pins);
    const endpoints = {} as Record<'worker' | 'source', Options>;
    let epoch = 0;
    const ready = (value: boolean) => {
      endpoints.source.ready(value);
      endpoints.worker.ready(value);
    };
    const open: typeof checkoutChannel = (opts) => {
      endpoints[opts.side] = opts;
      return {
        close: vi.fn(),
        send: (msg) => {
          const e = epoch;
          setImmediate(() => {
            if (e !== epoch) return;
            if (!epoch && msg.kind === 'part' && msg.offset > 0) {
              epoch++;
              ready(false);
              ready(true);
              return;
            }
            endpoints[opts.side === 'source' ? 'worker' : 'source'].received(msg);
          });
          return true;
        },
      };
    };
    const close = serveCheckout({ ...connection, pins, workspaceId: 'w' }, open);
    try {
      const done = receiveCheckout(
        { ...connection, pins, root: target, cancelled: () => false },
        open,
      );
      ready(true);
      await done;
      expect(epoch).toBe(1);
      expect(git(cloudRepoPath(target, 'one'), 'rev-parse', 'HEAD')).toBe(pins[0].commit);
      expect(git(cloudRepoPath(target, 'two'), 'rev-parse', 'HEAD')).toBe(base);
    } finally {
      close();
    }
  });
  it('drops unrequested bytes and cancellation and closes stalled transfers', async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    const send = vi.fn(() => true);
    let worker!: Options;
    let cancelled = false;
    const start = () =>
      receiveCheckout(
        {
          ...connection,
          pins: [{ repositoryId: 'p', commit: base }],
          root: target,
          cancelled: () => cancelled,
        },
        (opts) => {
          worker = opts;
          return { close, send };
        },
      );
    const a = start();
    worker.ready(true);
    expect(send).toHaveBeenCalledWith({ kind: 'pull', repo: 0, offset: 0 });
    worker.received({
      kind: 'part',
      repo: 1,
      offset: 0,
      bytes: 'YQ==',
      last: true,
    } satisfies CheckoutFrame);
    await expect(a).rejects.toThrow();
    const b = expect(start()).rejects.toThrow();
    cancelled = true;
    await vi.advanceTimersByTimeAsync(250);
    await b;
    cancelled = false;
    const c = expect(start()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(300_000);
    await c;
    expect(close).toHaveBeenCalledTimes(3);
    expect(existsSync(target)).toBe(false);
  });
});
