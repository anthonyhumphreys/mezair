import { createHash } from 'node:crypto';
import type { PreviewFrame, PreviewPoint } from '../../shared/companion-preview.js';
import { companionPreviewTarget } from './browser.service.js';
import { getSimulatorPreviewStatus } from './simulator-preview.service.js';

const unavailable = 'Open Web or Simulator in this workspace on your Mac.';
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function point(v: unknown): v is PreviewPoint & Record<string, unknown> {
  return record(v) && [v.x, v.y].every((n) => typeof n === 'number' && n >= 0 && n <= 1);
}

let capturing = false;
let interacting = false;
export async function runCompanionPreview(
  payload: unknown,
  input: boolean,
): Promise<PreviewFrame | { unchanged: true } | { ok: true }> {
  if (!record(payload) || typeof payload.workspaceId !== 'string' || !payload.workspaceId)
    throw new Error('Choose a workspace.');
  const workspace = payload.workspaceId;
  const guest = companionPreviewTarget(workspace);
  if (!guest) throw new Error(unavailable);
  const { target, generation } = guest;
  if (!input) {
    for (let i = 0; i < 25 && target.isLoadingMainFrame(); i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (companionPreviewTarget(workspace)?.generation !== generation)
        throw new Error(unavailable);
    }
  }
  const url = new URL(target.getURL());
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(unavailable);
  const sim = getSimulatorPreviewStatus();
  const mode = sim.running && sim.url === url.origin ? 'simulator' : 'web';
  const check = () => {
    const live = companionPreviewTarget(workspace);
    if (
      live?.target !== target ||
      live.generation !== generation ||
      target.getURL() !== url.href ||
      target.isLoadingMainFrame()
    )
      throw new Error('Preview changed. Refresh to continue.');
  };
  check();
  if (input ? interacting : capturing) throw new Error('Preview is busy.');
  if (input) interacting = true;
  else capturing = true;
  try {
    const metrics = await target.debugger.sendCommand('Page.getLayoutMetrics');
    check();
    const { clientWidth: width, clientHeight: height } = metrics.cssLayoutViewport;
    if (!(width > 0 && height > 0 && width <= 16384 && height <= 16384))
      throw new Error(unavailable);
    const checkViewport = async () => {
      check();
      const { cssLayoutViewport: current } =
        await target.debugger.sendCommand('Page.getLayoutMetrics');
      check();
      if (current.clientWidth !== width || current.clientHeight !== height)
        throw new Error('Preview changed. Refresh to continue.');
    };
    const token = createHash('sha256')
      .update(JSON.stringify([generation, url.href, width, height, mode]))
      .digest('hex');
    if (!input) {
      const image = await target.capturePage();
      await checkViewport();
      if (image.isEmpty()) throw new Error(unavailable);
      const size = image.getSize();
      for (const edge of [1120, 800, 560]) {
        const ratio = Math.min(1, edge / Math.max(size.width, size.height));
        const scaled =
          ratio === 1
            ? image
            : image.resize({ width: Math.max(1, Math.round(size.width * ratio)), quality: 'good' });
        const data = scaled.toJPEG(66);
        if (data.length <= 150000) {
          const revision = createHash('sha256').update(token).update(data).digest('hex');
          if (payload.revision === revision) return { unchanged: true };
          return { target: token, mode, width, height, revision, jpeg: data.toString('base64') };
        }
      }
      throw new Error('Preview too large. Resize the Mac preview.');
    }
    if (payload.target !== token || !record(payload.input))
      throw new Error('Preview changed. Refresh to continue.');
    const action = payload.input;
    if (mode === 'simulator' && !['reload', 'tap', 'swipe'].includes(String(action.kind)))
      throw new Error('Use the simulator keyboard.');
    const send = async (method: string, params: Record<string, unknown>) => {
      await checkViewport();
      await target.debugger.sendCommand(method, params);
    };
    if (action.kind === 'reload') target.reload();
    else if (
      action.kind === 'text' &&
      typeof action.text === 'string' &&
      action.text.length > 0 &&
      action.text.length <= 1000
    ) {
      await send('Input.insertText', { text: action.text });
    } else if (action.kind === 'enter' || action.kind === 'backspace') {
      const key = action.kind === 'enter' ? 'Enter' : 'Backspace';
      const params = { key, code: key, windowsVirtualKeyCode: key === 'Enter' ? 13 : 8 };
      await send('Input.dispatchKeyEvent', {
        ...params,
        type: 'keyDown',
        ...(key === 'Enter' ? { text: '\r' } : {}),
      });
      check();
      await target.debugger.sendCommand('Input.dispatchKeyEvent', { ...params, type: 'keyUp' });
    } else if ((action.kind === 'tap' || action.kind === 'swipe') && point(action)) {
      const x = action.x * (width - 1),
        y = action.y * (height - 1);
      const mouse = (type: string, x: number, y: number) =>
        send('Input.dispatchMouseEvent', {
          type,
          x,
          y,
          button: 'left',
          buttons: type === 'mouseReleased' ? 0 : 1,
          clickCount: 1,
        });
      const drag = async (dx: number, dy: number, steps: number) => {
        await mouse('mousePressed', x, y);
        try {
          for (let i = 1; i <= steps; i++) {
            await new Promise((r) => setTimeout(r, 16));
            await mouse('mouseMoved', x + (dx * i) / steps, y + (dy * i) / steps);
          }
          await mouse('mouseReleased', x + dx, y + dy);
        } catch (error) {
          // Cancel outside the resized viewport, never on a replacement page.
          check();
          await target.debugger.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            button: 'left',
            buttons: 0,
            clickCount: 0,
            x: -1,
            y: -1,
          });
          throw error;
        }
      };
      if (action.kind === 'tap') {
        await drag(0, 0, 0);
      } else if (point(action.end)) {
        const dx = action.end.x * (width - 1) - x,
          dy = action.end.y * (height - 1) - y;
        if (mode === 'web')
          await send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x,
            y,
            deltaX: -dx,
            deltaY: -dy,
          });
        else await drag(dx, dy, 8);
      } else throw new Error('Invalid swipe.');
    } else throw new Error('Invalid preview action.');
    return { ok: true };
  } finally {
    if (input) interacting = false;
    else capturing = false;
  }
}
