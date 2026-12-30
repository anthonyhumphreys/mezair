import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** A macOS host alone does not prove that Xcode has a usable iOS runtime.
 * Only the capability bit leaves this process, never simulator names or IDs. */
export function hasAvailableIOSSimulator(output: string): boolean {
  try {
    const { devices } = JSON.parse(output) as { devices: Record<string, unknown> };
    return Object.entries(devices).some(
      ([runtime, entries]) =>
        runtime.startsWith('com.apple.CoreSimulator.SimRuntime.iOS-') &&
        Array.isArray(entries) &&
        entries.some((device) => device?.isAvailable === true),
    );
  } catch {
    return false;
  }
}

let simulator: { until: number; value: Promise<boolean> } | undefined;

export function localIOSSimulatorAvailable(recheck = false): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(false);
  if (!recheck && simulator && simulator.until > Date.now()) return simulator.value;
  const run = promisify(execFile);
  // Calling the xcrun shim with no developer tools can open an install prompt.
  const value = run('/usr/bin/xcode-select', ['-p'], { timeout: 1_000 })
    .then(() =>
      run('/usr/bin/xcrun', ['simctl', 'list', 'devices', 'available', '--json'], {
        timeout: 3_000,
        maxBuffer: 2 * 1024 * 1024,
      }),
    )
    .then(
      ({ stdout }) => hasAvailableIOSSimulator(stdout),
      () => false,
    );
  simulator = { until: Date.now() + 60_000, value };
  return value;
}
