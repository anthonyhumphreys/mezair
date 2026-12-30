// Runs only synthetic component state; no user browser profile or repository is opened.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import sharp from 'sharp';
import { connectCdp } from './performance/cdp.mjs';

// Sample two periods of a striped transcript just above the rim and behind
// the empty editor, clear of the placeholder, buttons and rounded corners.
async function checkComposerGlass(cdp, sessionId) {
  const evaluate = (expression) => cdp.evaluate(sessionId, expression);
  const { glass, x, y } = await evaluate(`(async () => {
    const glass = matchMedia('(prefers-reduced-transparency: no-preference) and (forced-colors: none)').matches;
    const viewport = document.querySelector('[data-chat-scroll-container]');
    const surface = document.querySelector('.chat-composer-surface');
    viewport.style.backgroundImage = 'repeating-linear-gradient(90deg, black 0 14px, white 14px 28px)';
    await new Promise(requestAnimationFrame);
    const rect = surface.getBoundingClientRect();
    return { glass, x: Math.floor(rect.left + rect.width * 0.7), y: Math.floor(rect.top) - 2 };
  })()`);
  const clip = { x, y, width: 56, height: 40, scale: 1 };
  const { data } = await cdp.command('Page.captureScreenshot', { clip }, sessionId);
  await evaluate(
    `document.querySelector('[data-chat-scroll-container]').style.removeProperty('background-image')`,
  );
  const pixels = await sharp(Buffer.from(data, 'base64'))
    .removeAlpha()
    .greyscale()
    .raw()
    .toBuffer();
  const line = (row) => pixels.subarray(row * clip.width, (row + 1) * clip.width);
  const contrast = (samples) => Math.max(...samples) - Math.min(...samples);
  const above = contrast(line(0));
  const inside = line(34);
  const throughGlass = contrast(inside);
  if (!glass) {
    assert.ok(throughGlass < 5, 'The accessibility fallback must be opaque');
    return;
  }
  // Tint alone dims the stripes but leaves abrupt steps between adjacent pixels.
  const steepest = inside.reduce(
    (max, value, i) => (i ? Math.max(max, Math.abs(value - inside[i - 1])) : max),
    0,
  );
  console.log(
    `Transcript contrast above ${above}, inside ${throughGlass}, steepest step ${steepest}`,
  );
  assert.ok(above > 220, 'The transcript must stay clear up to the composer rim');
  assert.ok(throughGlass > 30, 'The transcript must remain visible through the glass');
  assert.ok(steepest < throughGlass / 3, 'The glass must blur sharp transcript edges');
}

// The queued pill floats over the transcript: only the pill itself may cover it.
async function checkQueuedPill(cdp, sessionId) {
  const { pill, beside, behind } = await cdp.evaluate(
    sessionId,
    `(async () => {
    const viewport = document.querySelector('[data-chat-scroll-container]');
    viewport.style.backgroundImage = 'repeating-linear-gradient(90deg, black 0 14px, white 14px 28px)';
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const pill = [...document.querySelectorAll('[data-testid="chat-attention-slot"] [role="status"]')]
      .find((node) => node.textContent.includes('queued for the next turn'));
    const { left, right, top, height } = pill.getBoundingClientRect();
    const y = top + height / 2;
    return {
      pill: { x: Math.ceil(left) + 12, y: Math.ceil(top) + 2 },
      beside: { x: Math.ceil(right) + 40, y: Math.ceil(top) + 2 },
      behind: viewport.contains(document.elementFromPoint(right + 40, y)),
    };
  })()`,
  );
  const contrastAt = async ({ x, y }) => {
    const clip = { x, y, width: 56, height: 2, scale: 1 };
    const { data } = await cdp.command('Page.captureScreenshot', { clip }, sessionId);
    const pixels = await sharp(Buffer.from(data, 'base64'))
      .removeAlpha()
      .greyscale()
      .raw()
      .toBuffer();
    return Math.max(...pixels) - Math.min(...pixels);
  };
  const besideContrast = await contrastAt(beside);
  const pillContrast = await contrastAt(pill);
  await cdp.evaluate(
    sessionId,
    `document.querySelector('[data-chat-scroll-container]').style.removeProperty('background-image')`,
  );
  console.log(
    `Transcript contrast beside the queued pill ${besideContrast}, inside ${pillContrast}`,
  );
  assert.ok(besideContrast > 220, 'The transcript must stay visible beside the queued pill');
  assert.ok(pillContrast < 20, 'The queued pill must keep its own opaque backing');
  assert.ok(behind, 'The transcript must stay clickable beside the queued pill');
}

async function checkMessageActions(cdp, sessionId) {
  const evaluate = (expression) => cdp.evaluate(sessionId, expression);
  const advance = `(async () => {
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent.trim() === 'Advance queued follow-up').click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  })()`;
  await evaluate(advance);
  await evaluate(advance);
  await checkQueuedPill(cdp, sessionId);

  for (const message of ['Original request', 'Original answer.']) {
    const row = `[...document.querySelectorAll('.message-bubble')]
      .find((element) => element.textContent.includes(${JSON.stringify(message)}))`;
    const { x, startY, endY } = await evaluate(`(async () => {
      const row = ${row};
      await Promise.all(row.getAnimations().map((animation) => animation.finished));
      const copy = row.querySelector('button[aria-label="Copy"]').getBoundingClientRect();
      return {
        x: Math.floor(copy.left + copy.width / 2),
        startY: Math.ceil(row.getBoundingClientRect().bottom) - 2,
        endY: Math.floor(copy.top + copy.height / 2),
      };
    })()`);
    const mouse = (type, y, extra = {}) =>
      cdp.command('Input.dispatchMouseEvent', { type, x, y, ...extra }, sessionId);
    for (let y = startY; y <= endY; y++) {
      await mouse('mouseMoved', y);
      assert.ok(
        await evaluate(`(${row}).matches(':hover')`),
        `Lost hover on "${message}" at y=${y}`,
      );
    }
    await mouse('mousePressed', endY, { button: 'left', clickCount: 1 });
    await mouse('mouseReleased', endY, { button: 'left', clickCount: 1 });
    assert.ok(
      await evaluate(`Boolean((${row}).querySelector('button[aria-label="Copied"]'))`),
      `Could not click Copy on "${message}"`,
    );
  }

  await evaluate(advance);
  await evaluate(advance);
  return { messageActions: 'pointer can reach and click Copy on both message types' };
}

const profile = mkdtempSync(join(tmpdir(), 'mezair-review-ui-'));
const chrome =
  process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = spawn(
  chrome,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--allow-file-access-from-files',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--window-size=1280,900',
    '--no-first-run',
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);
let spawnError;
browser.on('error', (error) => {
  spawnError = error;
});
const closed = new Promise((resolve) => browser.once('close', resolve));
let cdp;
try {
  const deadline = Date.now() + 30000;
  const portFile = join(profile, 'DevToolsActivePort');
  while (!existsSync(portFile)) {
    if (spawnError) throw spawnError;
    if (Date.now() > deadline) throw new Error('Synthetic review browser did not start');
    await wait(25);
  }
  const [port, endpoint] = readFileSync(portFile, 'utf8').trim().split('\n');
  cdp = await connectCdp(`ws://127.0.0.1:${port}${endpoint}`);
  let browserErrors = 0;
  let uncaughtExceptions = 0;
  cdp.onEvent((event) => {
    if (event.method === 'Runtime.exceptionThrown') uncaughtExceptions++;
    if (event.method === 'Runtime.exceptionThrown' && browserErrors++ < 10)
      console.error(
        'Fixture exception:',
        (
          event.params.exceptionDetails.exception?.description ??
          JSON.stringify(event.params.exceptionDetails)
        ).slice(0, 1800),
      );
    if (
      event.method === 'Runtime.consoleAPICalled' &&
      event.params.type === 'error' &&
      browserErrors++ < 10
    )
      console.error(
        'Fixture console:',
        event.params.args
          .map((value) => value.value ?? value.description)
          .join(' ')
          .slice(0, 1200),
      );
  });
  const results = [];
  for (const width of [1280, 720]) {
    for (const [page, check] of [
      ['index.html', 'checkReview'],
      ['chat-view.html', 'checkChatView'],
      ['recovery.html', 'checkRecovery'],
      ['mesh.html', 'checkMesh'],
      ['cloud-agent.html', 'checkCloudAgent'],
    ]) {
      console.log(`Checking ${page} at ${width}px`);
      const { targetId } = await cdp.command('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp.command('Target.attachToTarget', { targetId, flatten: true });
      await cdp.command('Page.enable', {}, sessionId);
      await cdp.command('Runtime.enable', {}, sessionId);
      await cdp.command(
        'Emulation.setDeviceMetricsOverride',
        { width, height: 900, deviceScaleFactor: 1, mobile: false },
        sessionId,
      );
      await cdp.command('Target.activateTarget', { targetId });
      let loadTimeout;
      let unsubscribe;
      const loaded = new Promise((resolve, reject) => {
        loadTimeout = setTimeout(() => reject(new Error('Review page did not load')), 30000);
        unsubscribe = cdp.onEvent((event) => {
          if (event.method === 'Page.loadEventFired' && event.sessionId === sessionId) resolve();
        });
      });
      try {
        await cdp.command(
          'Page.navigate',
          {
            url: pathToFileURL(
              resolve(process.env.REVIEW_FIXTURE_OUT ?? '/tmp/mezair-chat-review-fixture', page),
            ).href,
          },
          sessionId,
        );
        await loaded;
      } finally {
        clearTimeout(loadTimeout);
        unsubscribe?.();
      }
      await cdp.evaluate(
        sessionId,
        `new Promise((resolve,reject)=>{const deadline=Date.now()+30000;const poll=()=>typeof window.${check}==='function'?resolve(true):Date.now()>deadline?reject(new Error('Review fixture failed to load')):setTimeout(poll,25);poll()})`,
      );
      const messageActions =
        page === 'chat-view.html' ? await checkMessageActions(cdp, sessionId) : {};
      if (page === 'chat-view.html') await checkComposerGlass(cdp, sessionId);
      results.push({
        width,
        page,
        ...messageActions,
        ...(await cdp.evaluate(sessionId, `window.${check}()`)),
      });
      await cdp.command('Target.closeTarget', { targetId });
    }
  }
  if (uncaughtExceptions) throw new Error(`${uncaughtExceptions} uncaught browser exception(s)`);
  console.log(JSON.stringify({ viewports: results }));
} finally {
  cdp?.close();
  browser.kill('SIGTERM');
  await Promise.race([closed, wait(3000, undefined, { ref: false })]);
  if (browser.exitCode === null && browser.signalCode === null) {
    browser.kill('SIGKILL');
    await closed;
  }
  // Chrome helpers can finish writing after the browser process exits.
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
