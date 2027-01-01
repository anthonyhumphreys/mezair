import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import {
  installMeshPreviewBridge,
  MeshPreview,
} from '../../src/renderer/components/chat/replay/MeshPreview';
import { SyncConnectionSetup } from '../../src/renderer/components/onboard/SyncConnectionSetup';
import { useSyncMeshSetup } from '../../src/renderer/hooks/useSyncMeshSetup';
import type { MeshViewChange } from '../../src/shared/sync-runtime';
import type { MezairAPI } from '../../src/shared/ipc-api';
import '../../src/renderer/styles/global.css';

// The replay bridge keeps account state and checkout paths in memory.
window.mezair = {} as MezairAPI;
installMeshPreviewBridge('devices');
const root = createRoot(document.getElementById('root')!);
root.render(<MeshPreview view="devices" />);

function luminance(color: string) {
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
  if (!rgb) throw new Error('Expected an opaque device menu color, received ' + color);
  const [r, g, b] = rgb.slice(1).map((channel) => {
    const v = Number(channel) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function until(test: () => unknown, message: string) {
  const limit = Date.now() + 5000;
  while (!test()) {
    if (Date.now() > limit) throw new Error(message);
    await new Promise(requestAnimationFrame);
  }
}

const button = (label: string) =>
  Array.from(document.querySelectorAll('button')).find(
    (element) => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === label,
  );
async function click(label: string) {
  await until(() => button(label)?.disabled === false, 'Expected button ' + label);
  button(label)!.click();
}

function AccountProbe() {
  const { runtime, devices } = useSyncMeshSetup();
  return (
    <output>
      {runtime?.auth.accountId}/{devices[0]?.displayName}
    </output>
  );
}

function RecoveryProbe() {
  const setup = useSyncMeshSetup();
  return <SyncConnectionSetup setup={setup} securityCompact={false} />;
}

async function checkAccountSwitch() {
  installMeshPreviewBridge('devices');
  const api = window.mezair.syncRuntime;
  const listeners = new Set<(change: MeshViewChange) => void>();
  const [runtime, security, devices] = await Promise.all([
    api.status(),
    api.getDeviceSecurityStatus(),
    api.meshDeviceRoster(),
  ]);
  let accountId = 'previous';
  let finish: (() => void) | undefined;
  api.onMeshViewsChanged = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  api.status = async () => ({ ...runtime, auth: { ...runtime.auth, accountId } });
  api.refreshHostedEntitlement = async () => {
    if (accountId === 'previous')
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    return null;
  };
  api.getDeviceSecurityStatus = async () => ({ ...security, accountId });
  api.meshDeviceRoster = async () => [{ ...devices[0]!, displayName: accountId }];
  root.render(<AccountProbe />);
  await until(() => finish, 'The first account must reach the entitlement read');
  accountId = 'current';
  for (const listener of listeners)
    listener({ live: false, areas: ['devices', 'jobs', 'handoffs'], reset: true });
  const matches = () => document.querySelector('output')?.textContent === 'current/current';
  await until(matches, 'Settings must restart for the new account before the old read resolves');
  finish!();
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  if (!matches()) throw new Error('A late account response replaced the new account');

  let expired = false;
  api.status = async () => ({
    ...runtime,
    sessionExpired: expired,
    auth: { ...runtime.auth, accountId },
  });
  api.getDeviceSecurityStatus = async () => ({
    ...security,
    accountId,
    configured: accountId === 'replace',
    canConfigure: true,
  });
  const reset = () => {
    for (const listener of listeners)
      listener({
        live: false,
        areas: ['devices', 'jobs', 'handoffs'],
        reset: true,
        ...(expired && { sessionExpired: true }),
      });
  };
  root.render(
    <MemoryRouter>
      <RecoveryProbe />
    </MemoryRouter>,
  );
  let deliverOld: (() => void) | undefined;
  for (const mode of ['shown', 'create', 'replace', 'reject', 'switch', 'acknowledge']) {
    const sample = 'synthetic-unsaved-code-' + mode;
    let finishCode: (() => void) | undefined;
    const issue = async () => {
      if (mode !== 'shown')
        await new Promise<void>((resolve) => {
          finishCode = resolve;
        });
      if (mode === 'reject') throw new Error('Synthetic issuance failure');
      return { recoveryCode: sample };
    };
    api.setupDeviceRecovery = api.replaceDeviceRecovery = issue;
    accountId = mode;
    expired = false;
    reset();
    await until(() => document.body.textContent?.includes('Account ' + mode), 'Expected ' + mode);
    if (document.body.textContent?.includes('synthetic-unsaved-code-'))
      throw new Error('A recovery code crossed accounts');
    await click(mode === 'replace' ? 'Replace recovery code' : 'Continue and create recovery code');
    const visible = () => document.body.textContent?.includes(sample);
    await until(() => (mode === 'shown' ? visible() : finishCode), 'Missing ' + mode + ' request');
    expired = true;
    reset();
    await until(() => button('Sign in again'), 'Expected an expired session');
    if (!button('Sign in again')?.disabled)
      throw new Error('Sign-in allowed before recovery code delivery during ' + mode);
    if (mode === 'switch') {
      deliverOld = finishCode;
      continue;
    }
    deliverOld?.();
    await new Promise(requestAnimationFrame);
    if (document.body.textContent?.includes('synthetic-unsaved-code-switch'))
      throw new Error('A late recovery code crossed accounts');
    finishCode?.();
    if (mode === 'reject') {
      await until(
        () => button('Sign in again')?.disabled === false,
        'Failed issuance blocked sign-in',
      );
      continue;
    }
    await until(visible, 'Session expiry lost the ' + mode + ' recovery code');
    if (!button('Sign in again')?.disabled)
      throw new Error('Sign-in allowed before saving the ' + mode + ' recovery code');
    if (mode === 'acknowledge') {
      const label = [...document.querySelectorAll('label')].find((el) =>
        el.textContent?.includes('I saved this recovery code'),
      );
      label?.querySelector('input')?.click();
      await click('Done');
      await until(
        () => !visible() && button('Sign in again')?.disabled === false,
        'Saving did not release sign-in',
      );
    }
  }
  accountId = 'different';
  expired = false;
  reset();
  await until(
    () => document.body.textContent?.includes('Account different'),
    'Expected the next account',
  );
  if (document.body.textContent?.includes('synthetic-unsaved-code-'))
    throw new Error('A recovery code crossed accounts');
}

Object.assign(window, {
  async checkMesh() {
    await until(
      () => document.querySelector('.chat-run-target optgroup option'),
      'Missing Run on devices',
    );
    const themes = [
      'dark',
      'light',
      'token-bender',
      'agent-after-hours',
      'prompt-whisperer',
      'merge-conflict',
    ];
    for (const theme of themes) {
      document.documentElement.dataset.theme = theme;
      for (const row of document.querySelectorAll(
        '.chat-run-target, .chat-run-target option, .chat-run-target optgroup',
      )) {
        const style = getComputedStyle(row);
        const fg = luminance(style.color);
        const bg = luminance(style.backgroundColor);
        if ((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) < 4.5)
          throw new Error('Insufficient Run on contrast for ' + theme);
      }
    }
    document.documentElement.dataset.theme = 'dark';
    installMeshPreviewBridge('locked');
    root.render(
      <MemoryRouter>
        <MeshPreview view="locked" />
      </MemoryRouter>,
    );
    // Cloud provider settings can mount other password fields before the
    // account and its local credential store finish loading.
    const passphrase = () =>
      button('Unlock and continue')?.form?.querySelector<HTMLInputElement>(
        'input[autocomplete="current-password"]:enabled',
      );
    await until(passphrase, 'Expected vault prompt');
    if (/The live connection is up|0 devices/.test(document.body.innerText))
      throw new Error('A locked vault was reported as connected or empty');
    const input = passphrase()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      'fixture-only',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await click('Unlock and continue');
    await click('Set up checkouts for Storefront');
    await click('Choose folder');
    await click('Connect existing');
    await click('Clone here');
    await click('Check all');
    await until(
      () => document.body.innerText.split('Fast-forward main').length === 3,
      'Expected two reviewed upgrades',
    );
    await click('Fast-forward main');
    await until(
      () => document.body.innerText.includes('Updated with origin/main'),
      'Expected update receipt',
    );
    if (!button('Fast-forward main')) throw new Error('Updating one repo also changed its sibling');
    await click('Done');
    await until(() => button('Manage checkouts for Storefront'), 'Missing saved checkouts');
    await checkAccountSwitch();
    return { themes: themes.length, checkouts: 2, accountSwitch: true, recoveryExpiry: true };
  },
});
