import { describe, expect, it, vi } from 'vitest';
import type { HandoffRecord } from '../../../shared/sync-runtime';
import { readSessionMeshState } from '../session-mesh-state';

const ownership = { ownerEnrollmentId: 'source', generation: 3, state: 'relinquished' } as const;
const snapshot = { ownership, latestId: 'recent' };
const transfer: HandoffRecord = {
  id: 'recent',
  sessionId: 's',
  sourceEnrollmentId: 'source',
  targetEnrollmentId: 'studio',
  sourceGeneration: 3,
  targetGeneration: 4,
  state: 'completed',
  checkpoint: null,
  cancelledFrom: null,
  cancelReason: null,
  createdAt: '2026-12-26T00:00:00Z',
  updatedAt: '2026-12-26T00:01:00Z',
};

describe('session handoff status', () => {
  it('leaves a local session alone without calling the backend', async () => {
    const get = vi.fn();
    expect(
      await readSessionMeshState('s', () => ({ ownership: null, latestId: null }), get),
    ).toEqual({ ownership: null, handoff: null });
    expect(get).not.toHaveBeenCalled();
  });
  it('does not substitute an older completion for an unreachable move', async () => {
    const get = vi.fn(async (id: string) => {
      if (id === 'recent') throw new Error('offline');
      return { ...transfer, id, sourceGeneration: 1 };
    });
    expect(await readSessionMeshState('s', () => snapshot, get)).toEqual({
      ownership,
      handoff: 'unavailable',
    });
    expect(get.mock.calls).toEqual([['recent']]);
  });
  it.each([
    { sourceGeneration: 1 },
    { sourceEnrollmentId: 'elsewhere' },
    { id: 'earlier' },
    { sessionId: 'other' },
  ])('rejects a mismatched completion %o', async (patch) => {
    const state = await readSessionMeshState(
      's',
      () => snapshot,
      async () => ({ ...transfer, ...patch }),
    );
    expect(state.handoff).toBe('unavailable');
  });
  it('does not show success when another handoff starts during the read', async () => {
    const local = { ...snapshot };
    const state = await readSessionMeshState(
      's',
      () => local,
      async () => {
        local.latestId = 'newer';
        return transfer;
      },
    );
    expect(state.handoff).toBe('unavailable');
  });
  it('ignores the previous outgoing move after ownership returns', async () => {
    const local = {
      ...snapshot,
      ownership: { ...ownership, state: 'owned' as const, generation: 5 },
    };
    const state = await readSessionMeshState(
      's',
      () => local,
      async () => transfer,
    );
    expect(state).toEqual({ ownership: local.ownership, handoff: null });
  });
  it('reports a matching completion for this source generation', async () => {
    expect(
      await readSessionMeshState(
        's',
        () => snapshot,
        async () => transfer,
      ),
    ).toEqual({ ownership, handoff: transfer });
  });
});
