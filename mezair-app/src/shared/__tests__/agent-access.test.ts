import { describe, expect, it } from 'vitest';
import {
  advertisedAccessModes,
  providerAccessMode,
  workflowAccessMode,
  portableAgentAccess,
  inheritedPermissionProfile,
  assertDesktopChatAccess,
  assertWorkerAccessSupported,
  supportsPermissionProfile,
} from '../agent-access';
import {
  ACP_AGENT_PROVIDERS,
  isDesktopChatOnlyProvider,
  WORKER_AGENT_PROVIDERS,
} from '../agent-providers';

describe('provider access contracts', () => {
  it('never translates native Smart or Accept edits into Codex no-escalation sandbox authority', () => {
    expect(portableAgentAccess('devin', 'workspace-auto')).toEqual({
      mode: 'on-request',
      permissionProfile: 'auto-review',
    });
    expect(portableAgentAccess('claude', 'workspace-auto')).toEqual({
      mode: 'on-request',
      permissionProfile: 'accept-edits',
    });
    expect(portableAgentAccess('codex', 'workspace-auto')).toEqual({
      mode: 'workspace-auto',
      permissionProfile: 'default',
    });
    expect(() => inheritedPermissionProfile('codex', 'dont-ask')).toThrow('cannot inherit');
  });
  it.each(ACP_AGENT_PROVIDERS.filter((provider) => !isDesktopChatOnlyProvider(provider)))(
    '%s keeps planning separate from tool approval',
    (provider) => {
      expect(providerAccessMode(provider, 'full-access', 'plan')).toBe('plan');
      expect(providerAccessMode(provider, 'on-request', 'plan')).toBe('plan');
    },
  );
  it.each(['agy', 'muse'] as const)(
    'limits %s to local interactive on-request access with default approvals',
    (provider) => {
      expect(WORKER_AGENT_PROVIDERS).not.toContain(provider);
      expect(providerAccessMode(provider, 'on-request')).toBe('on-request');
      expect(() => providerAccessMode(provider, 'on-request', 'plan')).toThrow('on-request');
      for (const mode of ['read-only', 'workspace-auto', 'full-access'] as const)
        expect(() => assertDesktopChatAccess(provider, mode)).toThrow('on-request');
      expect(supportsPermissionProfile(provider, 'auto-review')).toBe(false);
      expect(() => assertWorkerAccessSupported(provider, 'on-request')).toThrow(
        'interactive chat only',
      );
      expect(() => assertWorkerAccessSupported(provider, 'on-request', 'default', true)).toThrow(
        'interactive chat only',
      );
    },
  );
  it('honours the reviewed chat override while retaining the ceiling for saved workflows', () => {
    expect(workflowAccessMode('full-access', 'on-request', true)).toBe('full-access');
    expect(workflowAccessMode('read-only', 'full-access')).toBe('read-only');
    expect(workflowAccessMode(undefined, 'workspace-auto')).toBe('workspace-auto');
    expect(workflowAccessMode('full-access', 'on-request')).toBe('on-request');
  });
  it('keeps missing and explicitly empty capability responses distinct', () => {
    expect(advertisedAccessModes({})).toBeUndefined();
    expect(advertisedAccessModes({ modes: { availableModes: [] } })).toEqual([]);
    expect(
      advertisedAccessModes({ modes: { availableModes: [{ id: 'smart' }, null, { id: 1 }] } }),
    ).toEqual(['smart']);
  });
});
