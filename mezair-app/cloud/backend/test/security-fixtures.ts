import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { HYBRID_DEVICE_PUBLIC_KEY_BYTES } from '../../contract/recipient-seal';
import { encodeBase64Url } from '../src/device-security';

export function recoveryChallengeIdentity(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(HYBRID_DEVICE_PUBLIC_KEY_BYTES));
  bytes[31] &= 0x7f;
  return btoa(String.fromCharCode(...bytes));
}

export async function recoverySigningMaterial() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const exported = (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer;
  const ed25519Public = new Uint8Array(exported);
  const mlDsa = ml_dsa65.keygen();
  return {
    publicKey: encodeBase64Url(new Uint8Array([...ed25519Public, ...mlDsa.publicKey])),
    sign: async (message: Uint8Array) => {
      const classical = new Uint8Array(
        await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new Uint8Array(message)),
      );
      return encodeBase64Url(new Uint8Array([...classical, ...ml_dsa65.sign(message, mlDsa.secretKey)]));
    },
  };
}
