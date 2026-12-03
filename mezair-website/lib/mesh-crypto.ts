// Browser-side recipient decapsulation and AES-GCM for the hosted dashboard.
// Private key bytes can be held in an encrypted vault between approved sessions.

"use client";

import {
  XWING_RECIPIENT,
  XWING_RECIPIENT_SEAL,
  type RecipientSealedValue,
} from "../../mezair-app/cloud/contract/recipient-seal";
import type {
  BrowserWorkspaceCommandEnvelope,
  BrowserWorkspaceOperation,
  BrowserWorkspaceResultEnvelope
} from "./hosted/types";
import { BROWSER_WORKSPACE_MAX_RESULT_PLAINTEXT_BYTES } from "./hosted/types";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ---- base64 helpers -----------------------------------------------------------

function b64encode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function b64decode(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function generateBrowserKeypair(): Promise<{ priv: Uint8Array; pub: Uint8Array }> {
  const { ml_kem768_x25519 } = await import("@noble/post-quantum/hybrid.js");
  const { publicKey, secretKey } = ml_kem768_x25519.keygen();
  return { priv: secretKey, pub: publicKey };
}

export async function openBrowserRecipientSeal(
  seal: RecipientSealedValue,
  priv: Uint8Array,
  pub: Uint8Array,
  aad: string,
): Promise<Uint8Array> {
  const { encapsulationBytes, info, publicKeyBytes } = XWING_RECIPIENT;
  if (pub.length !== publicKeyBytes || seal.enc !== XWING_RECIPIENT_SEAL) {
    throw new Error("Invalid X-Wing recipient seal");
  }
  const encapsulation = decodeFixedBase64(seal.ephPub, encapsulationBytes, "encapsulation");
  const nonce = decodeFixedBase64(seal.nonce, 12, "nonce");
  const ct = assertCiphertext(seal.ct, "recipient ciphertext");
  const { ml_kem768_x25519 } = await import("@noble/post-quantum/hybrid.js");
  const shared = ml_kem768_x25519.decapsulate(encapsulation, priv);
  try {
    const salt = new Uint8Array(encapsulation.length + pub.length);
    salt.set(encapsulation);
    salt.set(pub, encapsulation.length);
    const key = await hkdfSha256(shared, salt, info);
    return await aesGcmOpen(key, nonce, aad, ct);
  } finally {
    shared.fill(0);
  }
}

async function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string
): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, [
    "deriveKey"
  ]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: salt as BufferSource,
      info: encoder.encode(info) as BufferSource
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
}

async function aesGcmOpen(
  key: CryptoKey,
  nonce: Uint8Array,
  aad: string,
  ct: Uint8Array
): Promise<Uint8Array> {
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: nonce as BufferSource,
      additionalData: encoder.encode(aad) as BufferSource
    },
    key,
    ct as BufferSource
  );
  return new Uint8Array(plaintext);
}

async function aesGcmSeal(
  key: CryptoKey,
  nonce: Uint8Array,
  aad: string,
  plaintext: Uint8Array
): Promise<Uint8Array> {
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce as BufferSource,
      additionalData: encoder.encode(aad) as BufferSource
    },
    key,
    plaintext as BufferSource
  );
  return new Uint8Array(ciphertext);
}

async function importDsk(dsk: Uint8Array, usages: KeyUsage[]): Promise<CryptoKey> {
  if (dsk.byteLength !== 32) throw new Error("Dashboard session key must be 32 bytes.");
  return crypto.subtle.importKey("raw", dsk as BufferSource, "AES-GCM", false, usages);
}

// ---- Dashboard envelopes ------------------------------------------------------

export interface DashboardGrantEnvelope extends RecipientSealedValue {
  v: 1;
  requestId: string;
  browserPub: string;
  expiresAt: string;
}

export interface DashboardGrantInner {
  v: 1;
  dsk: string;
  scopes: string[];
  expiresAt: string;
  workspaceBindings?: Array<{ workspaceId: string; repositoryIds: string[] }>;
  /** Compatibility with the first Desktop grant implementation. */
  workspace?: { workspaceId: string; repoIds: string[] };
  /** The approving Desktop enrollment is bound into the sealed grant. */
  enrollmentId?: string;
  browserTrust?: {
    trustId: string;
    /** Initial grants carry the proof key; renewals carry metadata only. */
    proofKey?: string;
    expiresAt: string;
    targetEnrollmentId: string;
  };
}

export interface SealedSnapshot {
  enc: "aes-256-gcm";
  seq: number;
  nonce: string;
  ct: string;
}

/** Matches dashboardGrantAssociatedData in mezair-app/cloud/contract/sealed.ts. */
export function grantAssociatedData(input: {
  backendId: string;
  accountId: string;
  requestId: string;
  browserPub: string;
  expiresAt: string;
}): string {
  return [
    "mezair/dashboard-grant/v1",
    input.backendId,
    input.accountId,
    input.requestId,
    input.browserPub,
    input.expiresAt
  ].join("|");
}

/** Matches dashboardSnapshotAssociatedData in mezair-app/cloud/contract/sealed.ts. */
export function snapshotAssociatedData(input: {
  backendId: string;
  accountId: string;
  requestId: string;
  seq: number;
}): string {
  return [
    "mezair/dashboard/v1",
    input.backendId,
    input.accountId,
    input.requestId,
    String(input.seq)
  ].join("|");
}

/** Matches browserWorkspaceCommandAssociatedData in the shared contract. */
export function browserWorkspaceCommandAssociatedData(input: {
  backendId: string;
  accountId: string;
  requestId: string;
  commandId: string;
  operation: BrowserWorkspaceOperation;
  workspaceId: string;
  repositoryId?: string;
  expiresAt: string;
}): string {
  return [
    "mezair/browser-workspace-command/v1",
    input.backendId,
    input.accountId,
    input.requestId,
    input.commandId,
    input.operation,
    input.workspaceId,
    input.repositoryId ?? "",
    input.expiresAt
  ].join("|");
}

/** Matches browserWorkspaceResultAssociatedData in the shared contract. */
export function browserWorkspaceResultAssociatedData(input: {
  backendId: string;
  accountId: string;
  requestId: string;
  commandId: string;
  operation: BrowserWorkspaceOperation;
  workspaceId: string;
  repositoryId?: string;
  expiresAt: string;
}): string {
  return [
    "mezair/browser-workspace-result/v1",
    input.backendId,
    input.accountId,
    input.requestId,
    input.commandId,
    input.operation,
    input.workspaceId,
    input.repositoryId ?? "",
    input.expiresAt
  ].join("|");
}

function assertWorkspaceEnvelopeMetadata(
  envelope: BrowserWorkspaceCommandEnvelope | BrowserWorkspaceResultEnvelope,
  expected: {
    requestId: string;
    commandId: string;
    operation: BrowserWorkspaceOperation;
    workspaceId: string;
    repositoryId?: string;
    expiresAt: string;
  }
): void {
  if (
    envelope.v !== 1 ||
    envelope.enc !== "aes-256-gcm" ||
    envelope.requestId !== expected.requestId ||
    envelope.commandId !== expected.commandId ||
    envelope.operation !== expected.operation ||
    envelope.workspaceId !== expected.workspaceId ||
    (envelope.repositoryId ?? "") !== (expected.repositoryId ?? "") ||
    envelope.expiresAt !== expected.expiresAt
  ) {
    throw new Error("Browser workspace envelope metadata does not match the command.");
  }
}

function decodeFixedBase64(value: string, bytes: number, label: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error(`Invalid ${label}.`);
  }
  const decoded = b64decode(value);
  if (decoded.byteLength !== bytes) throw new Error(`Invalid ${label}.`);
  return decoded;
}

function assertCiphertext(value: string, label: string): Uint8Array {
  const decoded = b64decode(value);
  if (decoded.byteLength < 16) throw new Error(`Invalid ${label}.`);
  return decoded;
}

/**
 * Seals a browser-workspace command under the dashboard session key. The
 * command payload is never passed to a server action: it is JSON encrypted
 * here, while only the routing metadata travels in cleartext.
 */
export async function sealBrowserWorkspaceCommand(
  dsk: Uint8Array,
  input: {
    backendId: string;
    accountId: string;
    requestId: string;
    commandId: string;
    operation: BrowserWorkspaceOperation;
    workspaceId: string;
    repositoryId?: string;
    expiresAt: string;
    payload: unknown;
  }
): Promise<BrowserWorkspaceCommandEnvelope> {
  if (input.payload === undefined) throw new Error("Browser workspace command payload is required.");
  const serialized = JSON.stringify(input.payload);
  if (serialized === undefined) throw new Error("Browser workspace command payload is not JSON-serializable.");
  const encoded = encoder.encode(serialized);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const key = await importDsk(dsk, ["encrypt"]);
  const aad = browserWorkspaceCommandAssociatedData(input);
  const ct = await aesGcmSeal(key, nonce, aad, encoded);
  return {
    v: 1,
    enc: "aes-256-gcm",
    requestId: input.requestId,
    commandId: input.commandId,
    operation: input.operation,
    workspaceId: input.workspaceId,
    ...(input.repositoryId === undefined ? {} : { repositoryId: input.repositoryId }),
    expiresAt: input.expiresAt,
    nonce: b64encode(nonce),
    ct: b64encode(ct)
  };
}

/** Opens a command on a trusted Desktop-side client or a browser test. */
export async function openBrowserWorkspaceCommand(
  dsk: Uint8Array,
  envelope: BrowserWorkspaceCommandEnvelope,
  input: {
    backendId: string;
    accountId: string;
    requestId: string;
    commandId: string;
    operation: BrowserWorkspaceOperation;
    workspaceId: string;
    repositoryId?: string;
    expiresAt: string;
  }
): Promise<unknown> {
  assertWorkspaceEnvelopeMetadata(envelope, input);
  const key = await importDsk(dsk, ["decrypt"]);
  const plaintext = await aesGcmOpen(
    key,
    decodeFixedBase64(envelope.nonce, 12, "command nonce"),
    browserWorkspaceCommandAssociatedData({ ...input }),
    assertCiphertext(envelope.ct, "command ciphertext")
  );
  return JSON.parse(decoder.decode(plaintext)) as unknown;
}

/** Opens and authenticates an opaque Desktop result against its original command. */
export async function openBrowserWorkspaceResult(
  dsk: Uint8Array,
  envelope: BrowserWorkspaceResultEnvelope,
  input: {
    backendId: string;
    accountId: string;
    requestId: string;
    commandId: string;
    operation: BrowserWorkspaceOperation;
    workspaceId: string;
    repositoryId?: string;
    expiresAt: string;
  }
): Promise<unknown> {
  assertWorkspaceEnvelopeMetadata(envelope, input);
  const key = await importDsk(dsk, ["decrypt"]);
  const plaintext = await aesGcmOpen(
    key,
    decodeFixedBase64(envelope.nonce, 12, "result nonce"),
    browserWorkspaceResultAssociatedData({ ...input }),
    assertCiphertext(envelope.ct, "result ciphertext")
  );
  if (plaintext.byteLength > BROWSER_WORKSPACE_MAX_RESULT_PLAINTEXT_BYTES) {
    throw new Error("Browser workspace result is too large.");
  }
  return JSON.parse(decoder.decode(plaintext)) as unknown;
}

/** Seals an execution result under the DSK and its distinct result AAD. */
export async function sealBrowserWorkspaceResult(
  dsk: Uint8Array,
  input: {
    backendId: string;
    accountId: string;
    requestId: string;
    commandId: string;
    operation: BrowserWorkspaceOperation;
    workspaceId: string;
    repositoryId?: string;
    expiresAt: string;
    result: unknown;
  }
): Promise<BrowserWorkspaceResultEnvelope> {
  if (input.result === undefined) throw new Error("Browser workspace result is required.");
  const serialized = JSON.stringify(input.result);
  if (serialized === undefined) throw new Error("Browser workspace result is not JSON-serializable.");
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const key = await importDsk(dsk, ["encrypt"]);
  const ct = await aesGcmSeal(
    key,
    nonce,
    browserWorkspaceResultAssociatedData(input),
    encoder.encode(serialized)
  );
  return {
    v: 1,
    enc: "aes-256-gcm",
    requestId: input.requestId,
    commandId: input.commandId,
    operation: input.operation,
    workspaceId: input.workspaceId,
    ...(input.repositoryId === undefined ? {} : { repositoryId: input.repositoryId }),
    expiresAt: input.expiresAt,
    nonce: b64encode(nonce),
    ct: b64encode(ct)
  };
}

/**
 * Opens a sealed DSK grant: ECDH(priv, ephPub) → HKDF-SHA256(salt =
 * ephPub‖browserPub, 'mezair/keyring-wrap/v1') → AES-256-GCM under the
 * grant AAD. Returns null on any authentication or shape failure — the
 * caller treats it as "grant unreadable" and re-requests.
 */
export async function unwrapDashboardGrant(
  priv: Uint8Array,
  browserPub: Uint8Array,
  grant: DashboardGrantEnvelope,
  aadParts: { backendId: string; accountId: string }
): Promise<DashboardGrantInner | null> {
  try {
    const aad = grantAssociatedData({
      backendId: aadParts.backendId,
      accountId: aadParts.accountId,
      requestId: grant.requestId,
      browserPub: grant.browserPub,
      expiresAt: grant.expiresAt
    });
    if (grant.browserPub !== b64encode(browserPub)) return null;
    const plaintext = await openBrowserRecipientSeal(grant, priv, browserPub, aad);
    const inner = JSON.parse(decoder.decode(plaintext)) as DashboardGrantInner;
    if (inner.v !== 1 || typeof inner.dsk !== "string") return null;
    const dsk = b64decode(inner.dsk);
    return dsk.length === 32 ? inner : null;
  } catch {
    return null;
  }
}

/**
 * Opens a sealed snapshot under the DSK. The seq is authenticated by the
 * AAD, so a replayed or reordered snapshot fails to open rather than
 * silently reverting rendered state.
 */
export async function openDashboardSnapshot(
  dsk: Uint8Array,
  snapshot: SealedSnapshot,
  aadParts: { backendId: string; accountId: string; requestId: string }
): Promise<Record<string, unknown> | null> {
  try {
    const key = await crypto.subtle.importKey("raw", dsk as BufferSource, "AES-GCM", false, [
      "decrypt"
    ]);
    const aad = snapshotAssociatedData({ ...aadParts, seq: snapshot.seq });
    const plaintext = await aesGcmOpen(
      key,
      b64decode(snapshot.nonce),
      aad,
      b64decode(snapshot.ct)
    );
    const inner = JSON.parse(decoder.decode(plaintext)) as Record<string, unknown>;
    return typeof inner === "object" && inner !== null ? inner : null;
  } catch {
    return null;
  }
}

export function encodeBrowserPub(pub: Uint8Array): string {
  return b64encode(pub);
}

export function randomRequestId(): string {
  return crypto.randomUUID();
}

export function randomChallenge(): string {
  return b64encode(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * The out-of-band code a trusted Desktop shows next to this pending request.
 * Matches the Desktop derivation in sync-runtime.service.ts: SHA-256 over
 * `${browserPub}|${challenge}`, first 12 hex chars grouped in fours.
 */
export async function dashboardVerificationCode(
  browserPub: string,
  challenge: string
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`${browserPub}|${challenge}`)
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  return hex.slice(0, 12).toUpperCase().match(/.{1,4}/g)?.join("-") ?? hex.slice(0, 12).toUpperCase();
}

export function decodeDsk(inner: DashboardGrantInner): Uint8Array {
  return b64decode(inner.dsk);
}

export function decodeBase64(value: string): Uint8Array {
  return b64decode(value);
}

export function encodeBase64(value: Uint8Array): string {
  return b64encode(value);
}

/** HMAC-SHA256 renewal proof under a separately-issued browser trust key. */
export async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  if (keyBytes.byteLength !== 32) throw new Error("Dashboard browser trust key must be 32 bytes.");
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message) as BufferSource);
  return new Uint8Array(signature);
}
