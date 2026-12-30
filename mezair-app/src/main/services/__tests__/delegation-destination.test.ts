import { describe, expect, it } from 'vitest';
import type { ChatDelegationDestination } from '../../../shared/chat-delegation.js';
import { resolveDelegationDestination } from '../delegation-destination.js';
import { hasAvailableIOSSimulator } from '../mesh-device-tools.js';

const mac: ChatDelegationDestination = {
  id: 'device:air',
  label: 'My MacBook Air',
  deviceName: 'My-MacBook-Air.local',
  os: 'darwin',
  state: 'ready',
  workerState: 'ready',
  connectionState: 'degraded',
  capabilities: ['workflow-node', 'ios-simulator'],
  providers: ['codex'],
  target: { kind: 'device', enrollmentId: 'air' },
};
const task = { name: 'Simulate', workload: 'ios-simulator', destinationId: 'macbook air' } as const;
describe('named Mesh workloads', () => {
  it('matches this device by its name without moving the conversation', () => {
    const here: ChatDelegationDestination = { ...mac, id: 'local', target: { kind: 'local' } };
    for (const destinationId of ['this device', 'my macbook air', 'local']) {
      expect(resolveDelegationDestination([here], { ...task, destinationId }).target).toEqual({
        kind: 'local',
      });
    }
  });
  it('requires an unambiguous machine, never a cloud alias, partial word or a disappeared ID', () => {
    const other = { ...mac, id: 'device:other', deviceName: 'Other MacBook Air' };
    expect(() => resolveDelegationDestination([mac, other], task)).toThrow('More than one');
    for (const destinationId of ['air', 'device:lost', '...'])
      expect(() => resolveDelegationDestination([mac], { ...task, destinationId })).toThrow(
        'No trusted',
      );
    expect(() =>
      resolveDelegationDestination(
        [{ ...mac, target: { kind: 'existing-environment', environmentId: 'cloud' } }],
        task,
      ),
    ).toThrow('No trusted');
  });
  it('checks actual worker availability independently of direct connectivity', () => {
    expect(resolveDelegationDestination([mac], task).id).toBe(mac.id);
    for (const workerState of ['disabled', 'starting', 'offline'] as const)
      expect(() =>
        resolveDelegationDestination([{ ...mac, workerState, connectionState: 'online' }], task),
      ).toThrow();
    expect(() => resolveDelegationDestination([{ ...mac, os: 'win32' }], task)).toThrow(
      'iOS Simulator',
    );
    expect(() =>
      resolveDelegationDestination(
        [{ ...mac, capabilities: ['code-task', 'ios-simulator'] }],
        task,
      ),
    ).toThrow('cannot run delegated tasks');
    expect(() =>
      resolveDelegationDestination([{ ...mac, capabilities: ['workflow-node'] }], task),
    ).toThrow('iOS Simulator');
  });
  it('only advertises an installed, available iOS simulator', () => {
    const list = (os: string, isAvailable: boolean) =>
      JSON.stringify({
        devices: { [`com.apple.CoreSimulator.SimRuntime.${os}-26-0`]: [{ isAvailable }] },
      });
    expect(hasAvailableIOSSimulator(list('iOS', true))).toBe(true);
    for (const invalid of [list('iOS', false), list('watchOS', true), 'bad json', '{}'])
      expect(hasAvailableIOSSimulator(invalid)).toBe(false);
  });
});
