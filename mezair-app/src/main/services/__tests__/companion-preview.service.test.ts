import { beforeEach, expect, it, vi } from 'vitest';
import { runCompanionPreview } from '../companion-preview.service.js';
import { companionPreviewTarget } from '../browser.service.js';
import { getSimulatorPreviewStatus } from '../simulator-preview.service.js';

vi.mock('../browser.service.js', () => ({ companionPreviewTarget: vi.fn() }));
vi.mock('../simulator-preview.service.js', () => ({ getSimulatorPreviewStatus: vi.fn() }));
const sendCommand = vi
  .fn()
  .mockResolvedValue({ cssLayoutViewport: { clientWidth: 401, clientHeight: 801 } });
const image = {
  getSize: () => ({ width: 401, height: 801 }),
  isEmpty: () => false,
  toJPEG: () => Buffer.from('jpg'),
};
const guest = {
  target: {
    getURL: () => 'http://localhost:3200/',
    isLoadingMainFrame: () => false,
    debugger: { sendCommand },
    capturePage: vi.fn(async () => image),
  },
  generation: 'one',
};
const request = { workspaceId: 'ws' };
beforeEach(() => {
  vi.clearAllMocks();
  guest.generation = 'one';
  vi.mocked(getSimulatorPreviewStatus).mockReturnValue({ running: false });
  vi.mocked(companionPreviewTarget).mockImplementation((id) =>
    id === 'ws' ? (guest as unknown as ReturnType<typeof companionPreviewTarget>) : null,
  );
});
async function frame() {
  const value = await runCompanionPreview(request, false);
  if (!('mode' in value)) throw new Error('No frame');
  return value;
}
it('limits gestures to the workspace and the current view', async () => {
  await expect(runCompanionPreview({ workspaceId: 'other' }, false)).rejects.toThrow();
  const { target } = await frame();
  for (const input of [
    { kind: 'tap', x: -1, y: 1 },
    { kind: 'text', text: 'x'.repeat(1001) },
    { kind: 'evaluate' },
  ]) {
    await expect(runCompanionPreview({ ...request, target, input }, true)).rejects.toThrow();
  }
  guest.generation = 'next';
  await expect(
    runCompanionPreview({ ...request, target, input: { kind: 'reload' } }, true),
  ).rejects.toThrow(/changed/);
  expect(sendCommand.mock.calls.every(([op]) => op === 'Page.getLayoutMetrics')).toBe(true);
});
it('withholds a capture after target replacement', async () => {
  guest.target.capturePage.mockImplementationOnce(async () => {
    guest.generation = 'changed';
    return image;
  });
  await expect(frame()).rejects.toThrow(/changed/);
});
it('maps web scroll and simulator drag to the displayed viewport', async () => {
  const input = { kind: 'swipe', x: 0.5, y: 0.75, end: { x: 0.5, y: 0.25 } };
  const web = await frame();
  expect(web.mode).toBe('web');
  await runCompanionPreview({ ...request, target: web.target, input }, true);
  expect(sendCommand).toHaveBeenCalledWith(
    'Input.dispatchMouseEvent',
    expect.objectContaining({ type: 'mouseWheel', x: 200, y: 600, deltaY: 400 }),
  );
  vi.mocked(getSimulatorPreviewStatus).mockReturnValue({
    running: true,
    url: 'http://localhost:3200',
  });
  const sim = await frame();
  expect(sim.mode).toBe('simulator');
  await runCompanionPreview({ ...request, target: sim.target, input }, true);
  expect(sendCommand).toHaveBeenCalledWith(
    'Input.dispatchMouseEvent',
    expect.objectContaining({ type: 'mousePressed', y: 600 }),
  );
  expect(sendCommand).toHaveBeenLastCalledWith(
    'Input.dispatchMouseEvent',
    expect.objectContaining({ type: 'mouseReleased', y: 200 }),
  );
});

it('skips unchanged images but sends fresh bytes on a new target', async () => {
  const { revision } = await frame();
  expect(await runCompanionPreview({ ...request, revision }, false)).toEqual({ unchanged: true });
  guest.generation = 'new';
  expect(await runCompanionPreview({ ...request, revision }, false)).toHaveProperty('jpeg');
});
it('does not insert simulator text into the wrapper web page', async () => {
  vi.mocked(getSimulatorPreviewStatus).mockReturnValue({
    running: true,
    url: 'http://localhost:3200',
  });
  const { target } = await frame();
  await expect(
    runCompanionPreview({ ...request, target, input: { kind: 'text', text: 'example' } }, true),
  ).rejects.toThrow(/keyboard/);
});

it('rejects a resize during capture or before dispatch', async () => {
  const { target } = await frame();
  const resize = () =>
    sendCommand
      .mockResolvedValueOnce({ cssLayoutViewport: { clientWidth: 401, clientHeight: 801 } })
      .mockResolvedValueOnce({ cssLayoutViewport: { clientWidth: 400, clientHeight: 801 } });
  resize();
  await expect(frame()).rejects.toThrow(/changed/);
  resize();
  await expect(
    runCompanionPreview({ ...request, target, input: { kind: 'tap', x: 0, y: 0 } }, true),
  ).rejects.toThrow(/changed/);
  expect(sendCommand.mock.calls.every(([op]) => op === 'Page.getLayoutMetrics')).toBe(true);
});

it('releases outside the view when a simulator drag is interrupted by resize', async () => {
  vi.mocked(getSimulatorPreviewStatus).mockReturnValue({
    running: true,
    url: 'http://localhost:3200',
  });
  const { target } = await frame();
  const normal = { cssLayoutViewport: { clientWidth: 401, clientHeight: 801 } };
  sendCommand
    .mockResolvedValueOnce(normal)
    .mockResolvedValueOnce(normal)
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ cssLayoutViewport: { clientWidth: 400, clientHeight: 801 } });
  const input = { kind: 'swipe', x: 0.5, y: 0.5, end: { x: 0.8, y: 0.8 } };
  await expect(runCompanionPreview({ ...request, target, input }, true)).rejects.toThrow(/changed/);
  expect(sendCommand).toHaveBeenLastCalledWith(
    'Input.dispatchMouseEvent',
    expect.objectContaining({ type: 'mouseReleased', buttons: 0, x: -1, y: -1 }),
  );
});
