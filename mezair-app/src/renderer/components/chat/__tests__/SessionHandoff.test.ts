import { describe, expect, it } from 'vitest';
import type { SyncDevice } from '../../../../shared/sync-runtime';
import { deviceLabel, handoffLabel, handoffTargets } from '../SessionHandoff';

function device(enrollmentId: string, overrides: Partial<SyncDevice> = {}): SyncDevice {
  return {
    enrollmentId,
    installationId: 'install-' + enrollmentId,
    displayName: 'Studio Mac',
    revoked: false,
    createdAt: '2026-12-01T00:00:00Z',
    self: false,
    trustState: 'trusted',
    ...overrides,
  };
}

describe('session handoff', () => {
  it('checks local trust and omits the current and revoked devices', () => {
    const studio = device('studio');
    const devices = [
      device('self', { self: true }),
      studio,
      device('retired', { revoked: true }),
      device('new', { trustState: undefined, accountTrustState: 'trusted' }),
    ];
    expect(handoffTargets(devices, 'codex')).toEqual([studio]);
  });
  it('limits ephemeral destinations to supported customer workers', () => {
    const mine = device('mine', { enrollmentClass: 'ephemeral', customerWorker: true });
    const devices = [
      mine,
      device('other', { enrollmentClass: 'ephemeral' }),
      device('revoked', { ...mine, enrollmentId: 'revoked', revoked: true }),
    ];
    expect(handoffTargets(devices, 'codex')).toEqual([mine]);
    expect(handoffTargets(devices, 'claude')).toEqual([]);
    expect(handoffTargets(devices, 'devin')).toEqual([]);
  });
  it('only adds identifiers to ambiguous names, including matching suffixes', () => {
    const a = device('enr_a123456'),
      b = device('enr_b123456');
    expect(deviceLabel(a, [a])).toBe('Studio Mac');
    expect(deviceLabel(a, [a, b])).not.toBe(deviceLabel(b, [a, b]));
    const blank = device('enr_12345678', { displayName: ' ' });
    expect(deviceLabel(blank, [blank])).toBe('Device 12345678');
  });
  it('separates pausing, resuming and completion', () => {
    expect(handoffLabel('source-quiescing')).toBe('Pausing session');
    expect(handoffLabel('target-activating')).toBe('Resuming session');
    expect(handoffLabel('completed')).toBe('Session moved');
    expect(handoffLabel('failed')).toBe('Move failed');
    expect(handoffLabel('cancelled')).toBe('Move cancelled');
  });
});
