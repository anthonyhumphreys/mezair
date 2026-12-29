import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import type { UpdateTarget } from '../../shared/desktop-update.js';

export interface DesktopRelease {
  target: UpdateTarget;
  version: string;
  sha512: string;
  size: number;
  releaseDate: string;
}

export function updateConfig(origin = '', publicKey = '') {
  origin = origin.trim();
  publicKey = publicKey.trim();
  if (!origin && !publicKey) return null;
  const url = new URL(origin);
  if (url.protocol !== 'https:' || (origin !== url.origin && origin !== url.origin + '/')) {
    throw new Error('MEZAIR_UPDATE_ORIGIN must be a bare HTTPS origin.');
  }
  const key = createPublicKey({
    key: Buffer.from(publicKey, 'base64'),
    format: 'der',
    type: 'spki',
  });
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('MEZAIR_UPDATE_PUBLIC_KEY must be an Ed25519 public key.');
  }
  return { origin: url.origin, key };
}

/** Authenticate the exact signed string before interpreting any release fields. */
export function verifyDesktopFeed(
  raw: string,
  target: UpdateTarget,
  key: KeyObject,
): DesktopRelease {
  const { payload, signature } = JSON.parse(raw);
  if (
    typeof payload !== 'string' ||
    typeof signature !== 'string' ||
    !verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64'))
  ) {
    throw new Error('Invalid Desktop update signature.');
  }
  const release = JSON.parse(payload);
  if (
    release.kind !== 'mezair.desktop.update.v1' ||
    release.target !== target ||
    typeof release.version !== 'string' ||
    typeof release.sha512 !== 'string' ||
    !/^[A-Za-z0-9+/]{86}==$/.test(release.sha512) ||
    !Number.isSafeInteger(release.size) ||
    release.size <= 0 ||
    !Number.isFinite(Date.parse(release.releaseDate))
  ) {
    throw new Error('Invalid Desktop update manifest.');
  }
  return release;
}
