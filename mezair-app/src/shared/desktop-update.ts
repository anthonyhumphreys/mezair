export type DesktopUpdateState =
  | { phase: 'disabled' | 'idle' | 'checking' | 'current' | 'error' }
  | { phase: 'downloading' | 'ready'; version: string };

export type UpdateTarget = 'macos/arm64' | 'windows/x64' | 'linux/x64';

export function isUpdateTarget(target: string): target is UpdateTarget {
  return target === 'macos/arm64' || target === 'windows/x64' || target === 'linux/x64';
}

/** Only stable releases have a public update path. Never follow a URL supplied by a feed. */
export function updateAssetKey(target: UpdateTarget, version: string): string | null {
  if (
    typeof version !== 'string' ||
    !/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(version)
  ) {
    return null;
  }
  const name = {
    'macos/arm64': `Mezair-${version}-arm64-mac.zip`,
    'windows/x64': `Mezair.Setup.${version}.exe`,
    'linux/x64': `Mezair-${version}.AppImage`,
  }[target];
  return `${target}/releases/${version}/${name}`;
}
