import { MonitorSmartphone } from 'lucide-react';
import { SettingsLink } from '../shared/SettingsLink';
import { useDeviceAccess } from './useDeviceAccess';

/** Sync and Devices already show the request inline. Other categories provide a direct path. */
export function DeviceRequestShortcut() {
  const { policies } = useDeviceAccess();
  const count = policies.filter((policy) => policy.tier === 'pending').length;
  if (!count) return null;
  return (
    <SettingsLink
      to="devices#account-device-access"
      className="rounded-md bg-warning/10 px-2.5 py-1.5 text-xs"
    >
      <MonitorSmartphone size={14} aria-hidden="true" className="text-warning" />
      <span className="text-text-primary">
        {count} device {count === 1 ? 'request' : 'requests'}
      </span>
    </SettingsLink>
  );
}
