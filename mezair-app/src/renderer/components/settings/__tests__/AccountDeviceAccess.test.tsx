import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompanionEnrollmentPolicy } from '../../../../shared/types';
import { AccountDeviceAccess } from '../AccountDeviceAccess';
import { DeviceRequestShortcut } from '../DeviceRequestShortcut';
import { DevicesCategory } from '../categories/DevicesCategory';
import { readDeviceAccess, useDeviceAccess } from '../useDeviceAccess';

vi.mock('../useDeviceAccess', async (original) => ({
  ...(await original<typeof import('../useDeviceAccess')>()),
  useDeviceAccess: vi.fn(),
}));
vi.mock('../SettingsContext', () => ({
  useSettingsContext: () => ({
    draft: {
      settings: {},
      dirtyKeys: new Set(),
      savingKeys: new Set(),
      recentlySavedKeys: new Set(),
    },
  }),
}));

const request: CompanionEnrollmentPolicy = {
  accountId: 'account',
  displayName: 'Mezair Mobile',
  enrollmentId: 'enr_0123456789abcdef',
  firstSeenAt: '2026-12-22T00:37:15Z',
  updatedAt: '2026-12-22T00:37:15Z',
  decidedAt: null,
  tier: 'pending',
};
const previous: CompanionEnrollmentPolicy = {
  ...request,
  enrollmentId: 'enr_abcde12345',
  tier: 'steer',
  decidedAt: '2026-12-22T00:19:00Z',
};

function snapshot(
  policies: CompanionEnrollmentPolicy[],
  state: ReturnType<typeof useDeviceAccess>['state'] = 'ready',
) {
  vi.mocked(useDeviceAccess).mockReturnValue({ state, policies, refresh: vi.fn() });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('account device access', () => {
  it('counts only this account’s incoming requests without connecting to a host', async () => {
    vi.stubGlobal('window', {
      mezair: {
        syncRuntime: {
          status: async () => ({
            auth: { state: 'signed-in', accountId: 'account', enrollmentId: 'self' },
          }),
        },
        mobileCompanion: {
          listEnrollmentPolicies: async () => [
            { ...request, accountId: 'another' },
            { ...request, enrollmentId: 'self' },
            request,
            previous,
          ],
        },
      },
    });
    const data = await readDeviceAccess();
    expect(data.policies).toEqual([request, previous]);
    snapshot(data.policies);
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <DeviceRequestShortcut />
      </MemoryRouter>,
    );
    expect(html).toContain('1 device request');
    expect(html).toContain('href="/settings/devices#account-device-access"');
    snapshot([previous]);
    expect(renderToStaticMarkup(<DeviceRequestShortcut />)).toBe('');
  });

  it.each(['signed-out', 'expired'] as const)('hides old decisions while %s', async (state) => {
    const listEnrollmentPolicies = vi.fn();
    vi.stubGlobal('window', {
      mezair: {
        syncRuntime: {
          status: async () => ({
            auth: {
              state: state === 'expired' ? 'signed-in' : state,
              accountId: 'account',
              enrollmentId: 'self',
            },
            sessionExpired: state === 'expired',
          }),
        },
        mobileCompanion: { listEnrollmentPolicies },
      },
    });
    expect(await readDeviceAccess()).toEqual({ state, policies: [] });
    expect(listEnrollmentPolicies).not.toHaveBeenCalled();
    snapshot([], state);
    expect(
      renderToStaticMarkup(
        <MemoryRouter>
          <AccountDeviceAccess />
        </MemoryRouter>,
      ),
    ).toContain('href="/settings/sync"');
  });

  it('places a new request above an identical name, direct pairing and repository defaults', () => {
    snapshot([previous, request]);
    const html = renderToStaticMarkup(<DevicesCategory />);
    expect(html).toContain('id="settings-panel-account-device-access"');
    expect(html).toContain('enr_01234567');
    expect(html.indexOf('enr_01234567')).toBeLessThan(html.indexOf('enr_abcde123'));
    expect(html.indexOf('enr_abcde123')).toBeLessThan(html.indexOf('settings-panel-mobile'));
    expect(html.indexOf('settings-panel-mobile')).toBeLessThan(
      html.indexOf('settings-panel-general'),
    );
    expect(html).toContain('Approval requested');
    expect(html).toContain('Match the device ID');
    expect(html).toContain('Signing back in can create a new device ID with the same name.');
    expect(html).toContain('Dismiss…');
    expect(html).toContain('Deny');
    for (const level of ['View', 'Approve', 'Control'])
      expect(html).toContain(`aria-label="${level}"`);
    expect(html).not.toContain('aria-pressed="true"');
    expect(html).toContain('Change access');
    expect(html.replace(/<[^>]*>/g, '')).not.toContain('steer');
  });

  it('distinguishes a failed read from no request and gives a specific next step', () => {
    snapshot([], 'error');
    const error = renderToStaticMarkup(<AccountDeviceAccess />);
    expect(error).toContain('Try again');
    expect(error).not.toContain('Refresh devices');
    snapshot([]);
    expect(renderToStaticMarkup(<AccountDeviceAccess />)).toContain('Settings → Refresh devices');
  });

  it('guides an approved phone to refresh and a denied one to Change access', () => {
    snapshot([previous]);
    const allowed = renderToStaticMarkup(<AccountDeviceAccess />);
    expect(allowed).toContain('Stay signed in');
    expect(allowed).toContain('Settings → Refresh devices');
    expect(allowed).not.toContain('Approval requested');
    snapshot([{ ...previous, tier: 'denied' }]);
    const denied = renderToStaticMarkup(<AccountDeviceAccess />);
    expect(denied).toContain('Choose Change access');
    expect(denied).not.toContain('Refresh devices');
  });
});
