import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import {
  isXWingPublicKey,
  XWING_RECIPIENT,
  XWING_RECIPIENT_SEAL,
  type RecipientSealedValue,
} from '../../../cloud/contract/recipient-seal.js';

function deriveXWingWrapKey(
  recipient: Buffer,
  encapsulation: Uint8Array,
  sharedSecret: Uint8Array,
): Buffer {
  try {
    return Buffer.from(
      hkdfSync(
        'sha256',
        sharedSecret,
        Buffer.concat([encapsulation, recipient]),
        XWING_RECIPIENT.info,
        32,
      ),
    );
  } finally {
    sharedSecret.fill(0);
  }
}

export function sealToXWing(
  recipient: Buffer,
  plaintext: Uint8Array,
  aad: string,
): RecipientSealedValue {
  const { cipherText, sharedSecret } = xwing.encapsulate(recipient);
  const key = deriveXWingWrapKey(recipient, cipherText, sharedSecret);
  try {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    return {
      enc: XWING_RECIPIENT_SEAL,
      ephPub: Buffer.from(cipherText).toString('base64'),
      nonce: nonce.toString('base64'),
      ct: ct.toString('base64'),
    };
  } finally {
    key.fill(0);
  }
}

export function openXWing(
  recipient: Buffer,
  recipientSecret: Uint8Array,
  encapsulation: Buffer,
  nonce: Buffer,
  ciphertext: Buffer,
  aad: string,
): Buffer {
  const sharedSecret = xwing.decapsulate(encapsulation, recipientSecret);
  const key = deriveXWingWrapKey(recipient, encapsulation, sharedSecret);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(ciphertext.subarray(-16));
    return Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
  } finally {
    key.fill(0);
  }
}

/** Seal to a canonical base64-encoded X-Wing public key. */
export function sealRecipientEnvelope(
  recipient: string,
  plaintext: Uint8Array,
  aad: string,
): RecipientSealedValue {
  if (!isXWingPublicKey(recipient)) throw new Error('Invalid recipient public key');
  return sealToXWing(Buffer.from(recipient, 'base64'), plaintext, aad);
}

/** Open a recipient envelope after validating its wire format. */
export function openRecipientEnvelope(
  recipient: Buffer,
  recipientSecret: Uint8Array,
  envelope: RecipientSealedValue,
  aad: string,
): Buffer {
  const encapsulation = Buffer.from(envelope.ephPub, 'base64');
  const nonce = Buffer.from(envelope.nonce, 'base64');
  const ciphertext = Buffer.from(envelope.ct, 'base64');
  if (
    envelope.enc !== XWING_RECIPIENT_SEAL ||
    recipient.length !== XWING_RECIPIENT.publicKeyBytes ||
    encapsulation.length !== XWING_RECIPIENT.encapsulationBytes ||
    encapsulation.toString('base64') !== envelope.ephPub ||
    nonce.length !== 12 ||
    nonce.toString('base64') !== envelope.nonce ||
    ciphertext.length < 16 ||
    ciphertext.toString('base64') !== envelope.ct
  ) {
    throw new Error('Malformed X-Wing recipient envelope');
  }
  return openXWing(recipient, recipientSecret, encapsulation, nonce, ciphertext, aad);
}
