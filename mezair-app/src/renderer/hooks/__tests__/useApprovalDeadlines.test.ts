import { afterEach, expect, it, vi } from 'vitest';
import type { ApprovalRecord } from '../../../shared/sync-runtime';
import { preserveApprovalDecisions, useApprovalDeadlines } from '../useApprovalDeadlines';

// Capture the effect and its cleanup so the timer can be driven without a DOM.
const hooks = vi.hoisted(() => ({
  tick: vi.fn(),
  effect: vi.fn<(start: () => void | (() => void)) => void>(),
}));
vi.mock('react', () => ({
  useReducer: () => [0, hooks.tick],
  useEffect: hooks.effect,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each(['approved', 'denied'] as const)(
  'does not reopen a %s decision when a shared read was already pending',
  (state) => {
    const pending = {
      id: 'a',
      jobId: 'job',
      attemptId: 'attempt',
      generation: 1,
      actionDigest: 'digest',
      state: 'pending',
    } as ApprovalRecord;
    const current = [{ ...pending, state }];
    const another = { ...pending, id: 'another' };
    expect(preserveApprovalDecisions(current, [pending, another])).toEqual([...current, another]);
    expect(preserveApprovalDecisions([], [pending])).toEqual([pending]);
    expect(preserveApprovalDecisions(current, [])).toEqual([]);
    for (const changed of [
      { jobId: 'other' },
      { attemptId: 'other' },
      { generation: 2 },
      { actionDigest: 'other' },
    ]) {
      const fresh = { ...pending, ...changed };
      expect(preserveApprovalDecisions(current, [fresh])).toEqual([fresh]);
    }
  },
);

it('replaces the next approval deadline, catches up on visibility and cleans up on unmount', () => {
  vi.useFakeTimers();
  const events = new EventTarget();
  vi.stubGlobal('document', events);
  const pending = (offset: number) =>
    ({
      state: 'pending',
      expiresAt: new Date(Date.now() + offset).toISOString(),
    }) as ApprovalRecord;
  let cleanup: () => void = () => {};
  hooks.effect.mockImplementation((start) => {
    cleanup();
    cleanup = start() ?? (() => {});
  });
  const later = pending(8000);
  const earlier = pending(1000);
  const last = pending(12000);
  useApprovalDeadlines([later, last]);
  useApprovalDeadlines([earlier, later, last]);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(1001);
  expect(hooks.tick).toHaveBeenCalledTimes(1);
  expect(useApprovalDeadlines([earlier, later, last]).map((row) => row.state)).toEqual([
    'expired',
    'pending',
    'pending',
  ]);
  expect(earlier.state).toBe('pending');
  vi.setSystemTime(Date.now() + 7000);
  events.dispatchEvent(new Event('visibilitychange'));
  expect(hooks.tick).toHaveBeenCalledTimes(2);
  expect(useApprovalDeadlines([earlier, later, last]).map((row) => row.state)).toEqual([
    'expired',
    'expired',
    'pending',
  ]);
  expect(vi.getTimerCount()).toBe(1);
  cleanup();
  events.dispatchEvent(new Event('visibilitychange'));
  expect(vi.getTimerCount()).toBe(0);
  expect(hooks.tick).toHaveBeenCalledTimes(2);
});
