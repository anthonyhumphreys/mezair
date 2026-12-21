import { describe, expect, it } from 'vitest';
import {
  deviceAccessLabels,
  deviceTrustSourceLabel,
  deviceTrustStateLabel,
  securityEventLabel,
} from '../device-security-labels';

describe('device security labels', () => {
  it('identifies which permission is pending for a signed-in phone', () => {
    const device = {
      enrollmentId: 'phone',
      installationId: 'installation',
      createdAt: '2026-12-20',
      revoked: false,
      self: false,
      accountTrustState: 'trusted',
      accountTrustSource: 'automatic-auth',
      trustState: 'pending',
      hasSyncIdentity: false,
      hostAccess: null,
    } as const;
    expect(deviceAccessLabels(device)).toEqual({
      account: 'Trusted automatically',
      sync: 'No Sync identity yet',
      access: 'No request yet',
    });
    expect(
      deviceAccessLabels({ ...device, hasSyncIdentity: true, hostAccess: 'observe' }),
    ).toMatchObject({ sync: 'Waiting for approval', access: 'View' });
    expect(deviceAccessLabels({ ...device, hostAccess: 'pending' }).access).toBe(
      'Approval requested',
    );
  });

  it('keeps automatic trust explicit in the device roster', () => {
    expect(deviceTrustSourceLabel('automatic-auth')).toBe('Trusted automatically');
    expect(deviceTrustSourceLabel('manual-approval')).toBe('Approved by another trusted device');
    expect(deviceTrustSourceLabel('first-device')).toBe('First device');
  });

  it('distinguishes locked-capable trust states from revoked state labels', () => {
    expect(deviceTrustStateLabel('trusted')).toBe('Trusted');
    expect(deviceTrustStateLabel('pending')).toBe('Waiting for approval');
    expect(deviceTrustStateLabel('revoked')).toBe('Revoked');
  });

  it('maps backend security audit actions to user-facing activity labels', () => {
    expect(securityEventLabel('setPolicy', 'accepted:auto-trust-authenticated')).toBe(
      'Policy changed: new devices trusted automatically',
    );
    expect(securityEventLabel('setPolicy', 'accepted:require-approval')).toBe(
      'Policy changed: new devices require approval',
    );
    expect(securityEventLabel('updateRecovery')).toBe('Recovery code replaced');
    expect(securityEventLabel('device-auto-trusted')).toBe('Trusted automatically');
    expect(securityEventLabel('reset')).toBe('Encrypted data reset');
  });
});
