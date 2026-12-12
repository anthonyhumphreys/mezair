import { app } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { previewBuild } from '../../shared/preview-build.js';
import type { AutomationDaemonStatus } from '../../shared/types.js';

const AUTOMATION_DAEMON_LABEL = 'dev.anthonyhumphreys.mezair.automation-daemon';
const SYSTEMD_SERVICE_NAME = `${AUTOMATION_DAEMON_LABEL}.service`;

function isolated(): boolean {
  return Boolean(previewBuild || process.env.MEZAIR_DEV_USER_DATA_PATH?.trim());
}

// Device-local consent must never be imported or synced with workspace settings.
function consentPath(): string {
  return path.join(app.getPath('userData'), 'background-work.enabled');
}

export function backgroundWorkEnabled(): boolean {
  return !isolated() && fs.existsSync(consentPath());
}

export function setBackgroundWorkEnabled(enabled: boolean): void {
  if (typeof enabled !== 'boolean') throw new TypeError('Expected a background work preference.');
  if (isolated() || (!isMac() && !isLinux())) throw new Error('Background work is unavailable.');
  if (enabled) fs.writeFileSync(consentPath(), 'enabled\n');
  else fs.rmSync(consentPath(), { force: true });
}

function isMac(): boolean {
  return process.platform === 'darwin';
}

function isLinux(): boolean {
  return process.platform === 'linux';
}

function getLaunchAgentPath(): string {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${AUTOMATION_DAEMON_LABEL}.plist`);
}

function getSystemdServicePath(): string {
  return path.join(os.homedir(), '.config', 'systemd', 'user', SYSTEMD_SERVICE_NAME);
}

function getProgramArguments(): string[] {
  if (app.isPackaged) {
    return [process.execPath, '--automation-daemon'];
  }
  return [process.execPath, app.getAppPath(), '--automation-daemon'];
}

function plistXml(): string {
  const args = getProgramArguments()
    .map((arg) => `    <string>${escapeXml(arg)}</string>`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${AUTOMATION_DAEMON_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
${args}
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>WorkingDirectory</key>
    <string>${escapeXml(app.getPath('userData'))}</string>
    <key>StandardOutPath</key>
    <string>${escapeXml(path.join(app.getPath('userData'), 'automation-daemon.log'))}</string>
    <key>StandardErrorPath</key>
    <string>${escapeXml(path.join(app.getPath('userData'), 'automation-daemon.err.log'))}</string>
  </dict>
</plist>`;
}

function quoteSystemdArgument(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

export function systemdUnit(): string {
  const command = getProgramArguments().map(quoteSystemdArgument).join(' ');
  return `[Unit]
Description=Mezair automation daemon
After=graphical-session.target

[Service]
Type=simple
ExecStart=${command}
WorkingDirectory=${quoteSystemdArgument(app.getPath('userData'))}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function isLaunchAgentLoaded(): boolean {
  try {
    execFileSync('launchctl', ['list', AUTOMATION_DAEMON_LABEL], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function unloadLaunchAgent(): void {
  if (!isLaunchAgentLoaded()) return;
  execFileSync('launchctl', ['bootout', `gui/${process.getuid!()}/${AUTOMATION_DAEMON_LABEL}`], {
    stdio: 'ignore',
  });
}

function loadLaunchAgent(plistPath: string): void {
  execFileSync('launchctl', ['load', '-w', plistPath], { stdio: 'ignore' });
}

function runSystemctl(args: string[], bestEffort = false): boolean {
  try {
    execFileSync('systemctl', ['--user', ...args], { stdio: 'ignore' });
    return true;
  } catch (error) {
    if (!bestEffort) throw error;
    return false;
  }
}

function isSystemdAvailable(): boolean {
  try {
    execFileSync('systemctl', ['--user', '--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function isSystemdServiceLoaded(): boolean {
  return runSystemctl(['is-active', '--quiet', SYSTEMD_SERVICE_NAME], true);
}

export function isAutomationDaemonMode(): boolean {
  return !previewBuild && process.argv.includes('--automation-daemon');
}

export function getAutomationDaemonStatus(): AutomationDaemonStatus {
  if (isolated()) {
    return {
      enabled: false,
      supported: false,
      installed: false,
      loaded: false,
      mode: 'app',
      lastError: 'Background daemon controls are disabled in isolated profiles.',
    };
  }
  const plistPath = getLaunchAgentPath();
  const servicePath = getSystemdServicePath();
  if (isLinux()) {
    const supported = isSystemdAvailable();
    return {
      enabled: backgroundWorkEnabled(),
      supported,
      installed: fs.existsSync(servicePath),
      loaded: supported && isSystemdServiceLoaded(),
      mode: isAutomationDaemonMode() ? 'daemon' : 'app',
      label: SYSTEMD_SERVICE_NAME,
      servicePath,
      lastError: supported ? undefined : 'systemd user services are unavailable.',
    };
  }
  if (!isMac()) {
    return {
      enabled: false,
      supported: false,
      installed: false,
      loaded: false,
      mode: isAutomationDaemonMode() ? 'daemon' : 'app',
    };
  }

  return {
    enabled: backgroundWorkEnabled(),
    supported: true,
    installed: fs.existsSync(plistPath),
    loaded: isLaunchAgentLoaded(),
    mode: isAutomationDaemonMode() ? 'daemon' : 'app',
    label: AUTOMATION_DAEMON_LABEL,
    plistPath,
  };
}

export function installAutomationDaemon(): AutomationDaemonStatus {
  const status = getAutomationDaemonStatus();
  if (!status.enabled)
    return { ...status, lastError: 'Enable background work in Settings → Privacy first.' };
  if (!status.supported || (status.installed && status.loaded)) return status;
  if (isLinux()) {
    const servicePath = getSystemdServicePath();
    fs.mkdirSync(path.dirname(servicePath), { recursive: true });
    fs.writeFileSync(servicePath, systemdUnit(), 'utf8');
    runSystemctl(['daemon-reload']);
    runSystemctl(['enable', '--now', SYSTEMD_SERVICE_NAME]);
    return getAutomationDaemonStatus();
  }
  if (!isMac()) return getAutomationDaemonStatus();

  const plistPath = getLaunchAgentPath();
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.writeFileSync(plistPath, plistXml(), 'utf8');
  unloadLaunchAgent();
  loadLaunchAgent(plistPath);
  return getAutomationDaemonStatus();
}

export function uninstallAutomationDaemon(): AutomationDaemonStatus {
  if (isolated()) return getAutomationDaemonStatus();
  if (isLinux()) {
    const servicePath = getSystemdServicePath();
    const self = isAutomationDaemonMode();
    if (isSystemdAvailable()) {
      if (fs.existsSync(servicePath)) runSystemctl(['disable', SYSTEMD_SERVICE_NAME]);
      if (!self && (fs.existsSync(servicePath) || isSystemdServiceLoaded()))
        runSystemctl(['stop', SYSTEMD_SERVICE_NAME]);
    }
    fs.rmSync(servicePath, { force: true });
    // Never synchronously wait for our own SIGTERM handler.
    if (self) runSystemctl(['--no-block', 'stop', SYSTEMD_SERVICE_NAME]);
    runSystemctl(['daemon-reload'], true);
    return getAutomationDaemonStatus();
  }
  if (!isMac()) return getAutomationDaemonStatus();

  const plistPath = getLaunchAgentPath();
  // Remove the login entry first. Booting out our own legacy daemon may terminate us.
  fs.rmSync(plistPath, { force: true });
  unloadLaunchAgent();
  return getAutomationDaemonStatus();
}
