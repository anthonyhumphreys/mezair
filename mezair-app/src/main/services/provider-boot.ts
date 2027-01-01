import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const BOOT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let boot: Promise<string | null> | undefined;

// This identifier is local stop evidence only. A process restart, a clock
// adjustment and sleep must all leave it unchanged.
async function readBootId(): Promise<string | null> {
  try {
    let raw: string;
    if (process.platform === 'linux') {
      raw = await readFile('/proc/sys/kernel/random/boot_id', 'utf8');
    } else if (process.platform === 'darwin') {
      const result = await promisify(execFile)('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], {
        encoding: 'utf8',
        timeout: 1_000,
        maxBuffer: 256,
      });
      raw = result.stdout;
    } else return null;
    const id = raw.trim().toLowerCase();
    return BOOT_UUID.test(id) ? id : null;
  } catch {
    // Without reliable OS evidence require actual process exit.
    return null;
  }
}

export function providerBootId(): Promise<string | null> {
  return (boot ??= readBootId());
}

export function confirmedReboot(saved: string | null, current: string | null): boolean {
  return saved !== null && current !== null && BOOT_UUID.test(saved) && saved !== current;
}
