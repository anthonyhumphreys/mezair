import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { connectCdp } from '../performance/cdp.mjs';

const output = resolve(process.argv[2] ?? 'out/dojo-screenshots');
mkdirSync(output, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'mezair-dojo-capture-'));
const browser = spawn(
  process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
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
  const portFile = join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + 30000;
  while (!existsSync(portFile)) {
    if (spawnError) throw spawnError;
    if (Date.now() > deadline) throw new Error('Capture browser did not start');
    await wait(50);
  }
  const [port, endpoint] = readFileSync(portFile, 'utf8').trim().split('\n');
  cdp = await connectCdp(`ws://127.0.0.1:${port}${endpoint}`);
  const errors = [];
  cdp.onEvent((event) => {
    if (event.method === 'Runtime.exceptionThrown')
      errors.push(
        event.params.exceptionDetails.exception?.description ??
          JSON.stringify(event.params.exceptionDetails),
      );
    if (event.method === 'Runtime.consoleAPICalled' && event.params.type === 'error')
      errors.push(event.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  const { targetId } = await cdp.command('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.command('Target.attachToTarget', { targetId, flatten: true });
  const command = (method, params = {}) => cdp.command(method, params, sessionId);
  const evaluate = (expression) => cdp.evaluate(sessionId, expression);
  await command('Page.enable');
  await command('Runtime.enable');
  await command('Emulation.setDeviceMetricsOverride', {
    width: 1600,
    height: 1100,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await command('Emulation.setTimezoneOverride', { timezoneId: 'Europe/London' });
  await command('Emulation.setLocaleOverride', { locale: 'en-GB' });
  await command('Page.navigate', { url: 'http://127.0.0.1:4186/' });
  await evaluate(
    `new Promise((resolve,reject)=>{const deadline=Date.now()+45000;const poll=()=>document.body.innerText.includes('Session outcomes')?resolve(true):Date.now()>deadline?reject(new Error(document.body.innerText || 'No UI')):setTimeout(poll,100);poll()})`,
  );
  await evaluate(`document.fonts.ready`);
  await evaluate(`window.captureHelpers = {
    button(text) { const node=[...document.querySelectorAll('main button')].find(n => n.getClientRects().length && n.textContent.trim()===text); if(!node)throw new Error('Missing button: '+text);node.click(); },
    scroller() { return document.querySelector('main .overflow-auto'); },
    scrollToText(text) { const node=[...document.querySelectorAll('h2,h3,summary')].find(n=>n.getClientRects().length && n.textContent.trim()===text); if(!node)throw new Error('Missing heading: '+text); const scroller=this.scroller();scroller.scrollTop+=node.getBoundingClientRect().top-scroller.getBoundingClientRect().top-28; },
    top() { this.scroller().scrollTop=0; },
    settle() { return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))); }
  }`);
  const settle = async () => {
    await evaluate('captureHelpers.settle()');
    await wait(150);
  };
  const click = async (text) => {
    await evaluate(`captureHelpers.button(${JSON.stringify(text)})`);
    await settle();
  };
  const captures = [];
  const capture = async (name, description) => {
    // Repaint composited scroll layers before reading pixels in headless Chrome.
    await command('Emulation.setDeviceMetricsOverride', {
      width: 1601,
      height: 1100,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await settle();
    await command('Emulation.setDeviceMetricsOverride', {
      width: 1600,
      height: 1100,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await settle();
    const state = await evaluate(
      `({ title:document.title, width:innerWidth, height:innerHeight, overflow:document.documentElement.scrollWidth > innerWidth, alerts:[...document.querySelectorAll('[role="alert"]')].filter(n=>n.getClientRects().length).map(n=>n.textContent), headerTop:document.querySelector('main header').getBoundingClientRect().top, hit:document.elementFromPoint(310,25)?.textContent })`,
    );
    if (state.overflow || state.headerTop < 0 || state.alerts.length || errors.length)
      throw new Error(JSON.stringify({ state, errors }));
    const result = await command('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: 1600, height: 1100, scale: 1 },
    });
    writeFileSync(join(output, name), Buffer.from(result.data, 'base64'));
    captures.push({ file: name, description, width: 3200, height: 2200 });
    console.log('Captured ' + name + ' ' + JSON.stringify(state));
  };
  await capture(
    '01-performance-overview.png',
    'Session outcomes, duration, corrections, activity, trends and blockers.',
  );
  await click('Runs · 48');
  await click('Add persistent worktrees to chat threads');
  await evaluate('captureHelpers.top()');
  await capture(
    '02-session-drilldown.png',
    'Run detail with tools, context, token coverage and child-agent activity.',
  );
  await click('Usage & roles');
  await capture(
    '03-usage-and-roles.png',
    'Codex usage coverage, role consumption, monthly accounting and delivery spend.',
  );
  await click('Coaching & skills');
  await evaluate('captureHelpers.top()');
  await capture(
    '04-coaching-and-follow-through.png',
    'Workspace follow-through, coaching observations and crafted skills.',
  );
  await evaluate(
    `[...document.querySelectorAll('main summary')].find(n=>n.getClientRects().length && n.textContent.trim()==='Preview skill and evidence').click()`,
  );
  await settle();
  await evaluate("captureHelpers.scrollToText('Crafted for your workflow')");
  if (
    !(await evaluate(
      "[...document.querySelectorAll('main details[open]')].some(n=>n.getClientRects().length && n.innerText.includes('Evidence message IDs'))",
    ))
  )
    throw new Error('Skill evidence must be expanded');
  await capture(
    '05-crafted-skill-and-evidence.png',
    'Expanded SKILL.md draft, evidence links and copy/download controls.',
  );
  await evaluate(
    `[...document.querySelectorAll('main summary')].find(n=>n.getClientRects().length && n.textContent.trim()==='Preview skill and evidence').click()`,
  );
  await settle();
  await evaluate("captureHelpers.scrollToText('Curated matches')");
  await capture(
    '06-reusable-instructions.png',
    'Curated skill matches, reusable prompt recommendations and follow-through controls.',
  );
  await evaluate('captureHelpers.top()');
  await click('Performance');
  await click('Overview');
  await click('Review settings');
  await capture(
    '07-scheduled-reviews.png',
    'Weekly coaching schedule, review window and timezone settings.',
  );
  writeFileSync(
    join(output, 'manifest.json'),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        synthetic: true,
        renderer:
          'Production DojoView, DojoAnalyticsPanel, DojoCoachingPanel, Sidebar and WorkspaceProvider',
        fixture: 'scripts/dojo-screenshots/data.ts',
        viewport: { width: 1600, height: 1100, scale: 2 },
        browserErrors: errors,
        captures,
      },
      null,
      2,
    ) + '\n',
  );
} finally {
  cdp?.close();
  browser.kill('SIGTERM');
  await Promise.race([closed, wait(3000)]);
  if (browser.exitCode === null && browser.signalCode === null) {
    browser.kill('SIGKILL');
    await closed;
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
