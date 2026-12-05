/** Versioned recipient wrapping. Payload encryption and transport framing are independent. */
export const XWING_RECIPIENT_SEAL = 'xwing-hkdf-sha256-aes-256-gcm-v2';

export const XWING_RECIPIENT = {
  publicKeyBytes: 1216,
  encapsulationBytes: 1120,
  info: 'mezair/recipient-seal/xwing/v2',
} as const;

function decodeFixedBase64(value: unknown, length: number): string | null {
  if (typeof value !== 'string' || value.length !== Math.ceil(length / 3) * 4) return null;
  try {
    const bytes = atob(value);
    return bytes.length === length && btoa(bytes) === value ? bytes : null;
  } catch {
    return null;
  }
}

export function isXWingPublicKey(value: unknown): value is string {
  return decodeFixedBase64(value, XWING_RECIPIENT.publicKeyBytes) !== null;
}

export const CLASSICAL_DEVICE_PUBLIC_KEY_BYTES = 32;
export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;
export const HYBRID_DEVICE_SIGNING_KEY_OFFSET =
  CLASSICAL_DEVICE_PUBLIC_KEY_BYTES + XWING_RECIPIENT.publicKeyBytes;
export const HYBRID_DEVICE_PUBLIC_KEY_BYTES =
  HYBRID_DEVICE_SIGNING_KEY_OFFSET + ML_DSA_65_PUBLIC_KEY_BYTES;

/** The enrollment identity carries the static X25519, X-Wing and ML-DSA-65 public keys. */
export function decodeDeviceIdentityPublicKey(value: unknown): Uint8Array<ArrayBuffer> | null {
  const bytes = decodeFixedBase64(value, HYBRID_DEVICE_PUBLIC_KEY_BYTES);
  return bytes === null ? null : Uint8Array.from(bytes, (character) => character.charCodeAt(0));
}

export interface RecipientSealedValue {
  enc: typeof XWING_RECIPIENT_SEAL;
  /** X-Wing encapsulation (base64). */
  ephPub: string;
  nonce: string;
  ct: string;
}
