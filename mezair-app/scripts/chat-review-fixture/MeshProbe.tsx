import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import {
  installMeshPreviewBridge,
  MeshPreview,
} from '../../src/renderer/components/chat/replay/MeshPreview';
import type { MezairAPI } from '../../src/shared/ipc-api';
import '../../src/renderer/styles/global.css';

// The replay bridge keeps account state and checkout paths in memory.
window.mezair = {} as MezairAPI;
installMeshPreviewBridge('locked');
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
    return { themes: themes.length, checkouts: 2 };
  },
});
