import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => '/opt/Mezair App/resources/app',
    getPath: () => '/home/test/.config/Mezair App',
  },
}));

import { systemdUnit } from '../automation-daemon.service.js';

describe('systemdUnit', () => {
  it('runs the app in daemon mode and restarts it after failures', () => {
    const unit = systemdUnit();

    expect(unit).toContain('Description=Mezair automation daemon');
    expect(unit).toContain(
      `ExecStart="${process.execPath}" "/opt/Mezair App/resources/app" "--automation-daemon"`,
    );
    expect(unit).toContain('WorkingDirectory="/home/test/.config/Mezair App"');
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('WantedBy=default.target');
  });
});

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('node:fs', () => ({
  default: { existsSync: vi.fn(), rmSync: vi.fn(), writeFileSync: vi.fn() },
}));

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import {
  installAutomationDaemon,
  uninstallAutomationDaemon,
  setBackgroundWorkEnabled,
} from '../automation-daemon.service.js';

it('refuses direct installation and non-boolean opt-ins without device consent', () => {
  vi.mocked(fs.existsSync).mockReturnValue(false);
  expect(installAutomationDaemon()).toMatchObject({ enabled: false, installed: false });
  expect(() => setBackgroundWorkEnabled('false' as unknown as boolean)).toThrow(TypeError);
  expect(fs.writeFileSync).not.toHaveBeenCalled();
});

it('removes the Linux login service before requesting its own nonblocking stop', () => {
  vi.clearAllMocks();
  vi.stubGlobal('process', {
    ...process,
    platform: 'linux',
    argv: ['mezair', '--automation-daemon'],
  });
  try {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    uninstallAutomationDaemon();
    const commands = vi.mocked(execFileSync).mock.calls.map((call) => call[1]);
    const unit = 'dev.anthonyhumphreys.mezair.automation-daemon.service';
    expect(commands).toContainEqual(['--user', 'disable', unit]);
    expect(commands).toContainEqual(['--user', '--no-block', 'stop', unit]);
    const stop = commands.findIndex((args) => Array.isArray(args) && args.includes('stop'));
    expect(vi.mocked(fs.rmSync).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(execFileSync).mock.invocationCallOrder[stop],
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
