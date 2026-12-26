import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import assert from "node:assert/strict";
import { createCipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/mesh-crypto") {
      return nextResolve(new URL("../lib/mesh-crypto.ts", import.meta.url).href, context);
    }
    if (
      !specifier.endsWith(".js") &&
      !specifier.endsWith(".ts") &&
      (specifier.includes("cloud/contract/") ||
        (specifier.startsWith("./") && context.parentURL?.includes("/mezair-website/lib/hosted/")))
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(
      specifier === "./hosted/types" ? `${specifier}.ts` :
      context.parentURL?.endsWith("/mezair-app/cloud/contract/machine.ts") && specifier === "./browser-workspace"
        ? `${specifier}.ts`
        : specifier,
      context
    );
  }
});

const { hmacSha256 } = await import("../lib/mesh-crypto.ts");
const { BrowserWorkspaceKeyStore } = await import("../lib/browser-workspace-auth.ts");
const {
  browserMachineSessionTokenAssociatedData,
  browserMachineRouteCandidates,
  decideBrowserMachineCursor,
  isUsableBrowserMachineRoute,
  openBrowserMachineSessionToken,
  validateBrowserMachineClaims,
  verifyBrowserBootstrapHostProof,
} = await import("../lib/browser-workspace-transport.ts");
const {
  MESH_MACHINE_CAPABILITIES,
  meshMachineBootstrapHostProofMessage,
} = await import("../../mezair-app/cloud/contract/machine.ts");

function fromHex(value) {
  return new Uint8Array(Buffer.from(value, "hex"));
}

function toHex(value) {
  return Buffer.from(value).toString("hex");
}

test("browser renewal HMAC matches Node's SHA-256 implementation", async () => {
  const key = new Uint8Array(Array.from({ length: 32 }, (_, index) => index));
  const message = "mezair/dashboard-renewal-proof/v1|account|request|challenge";
  const expected = createHmac("sha256", key).update(message).digest();

  assert.deepEqual(await hmacSha256(key, message), new Uint8Array(expected));
  await assert.rejects(hmacSha256(new Uint8Array(31), message), /must be 32 bytes/);
});

test("browser machine routes reject expired and mixed-content destinations", () => {
  const now = Date.now();
  const route = {
    kind: "private",
    url: "http://192.168.1.22:47631",
    machineId: "machine-1",
    endpointGeneration: "generation-1234567890",
    reachableUntil: new Date(now + 60_000).toISOString(),
  };
  assert.equal(isUsableBrowserMachineRoute(route, "https:", now), false);
  assert.equal(isUsableBrowserMachineRoute(route, "http:", now), true);
  assert.equal(isUsableBrowserMachineRoute({ ...route, kind: "managed", url: "http://192.168.1.22" }, "http:", now), false);
  assert.equal(isUsableBrowserMachineRoute({ ...route, reachableUntil: new Date(now - 1).toISOString() }, "http:", now), false);

  const host = {
    enrollmentId: "enrollment-1",
    machineId: "machine-1",
    endpointGeneration: "generation-1234567890",
    protocolVersion: 2,
    capabilities: ["machine.session/2", "machine.stream/1"],
    operations: ["read.snapshot"],
    online: true,
    lastSeenAt: new Date(now).toISOString(),
    reachableUntil: new Date(now + 60_000).toISOString(),
    routes: [
      { ...route, url: "https://desktop.example" },
      { ...route, kind: "managed", url: "https://machine.example" },
    ],
    allocationState: "ready",
  };
  assert.deepEqual(browserMachineRouteCandidates(host, now).map((item) => item.kind), ["private", "managed"]);
  assert.deepEqual(browserMachineRouteCandidates({ ...host, capabilities: ["machine.session/2"] }, now), []);
});

test("browser machine bootstrap claims bind the grant, workspace, route and exact operations", () => {
  const now = Date.now();
  const keypair = { priv: new Uint8Array(32).fill(7), pub: new Uint8Array(32).fill(8) };
  const clientPublicKey = Buffer.from(keypair.pub).toString("base64");
  const authorization = {
    route: {
      kind: "managed",
      url: "https://machine.example",
      machineId: "machine-1",
      endpointGeneration: "generation-1234567890",
      reachableUntil: new Date(now + 60_000).toISOString(),
    },
    accountId: "account-1",
    grantId: "grant-1",
    targetEnrollmentId: "enrollment-1",
    workspaceId: "workspace-1",
    repositoryIds: ["repo-1"],
    scopes: [],
    dsk: new Uint8Array(32),
    origin: "https://mezair.example",
  };
  const claims = {
    v: 1,
    bootstrapId: "bootstrap-12345678",
    challenge: "abcdefghijklmnopqrstuvwx",
    accountId: "account-1",
    sourceEnrollmentId: null,
    machineId: "machine-1",
    endpointGeneration: "generation-1234567890",
    clientPublicKey,
    capabilities: ["machine.session/2", "machine.stream/1"],
    principal: {
      kind: "dashboard",
      accountId: "account-1",
      sourceBrowserId: "grant-1",
      grantId: "grant-1",
    },
    scope: {
      workspaceIds: ["workspace-1"],
      repositoryIds: ["repo-1"],
      scopes: [],
      operations: [],
    },
    issuedAt: new Date(now - 1_000).toISOString(),
    expiresAt: new Date(now + 30_000).toISOString(),
  };
  assert.equal(validateBrowserMachineClaims(claims, authorization, clientPublicKey, now), true);
  assert.equal(validateBrowserMachineClaims({ ...claims, machineId: "machine-2" }, authorization, clientPublicKey, now), false);
  assert.equal(validateBrowserMachineClaims({ ...claims, scope: { ...claims.scope, operations: ["command.submit"] } }, authorization, clientPublicKey, now), false);
  assert.ok(MESH_MACHINE_CAPABILITIES.includes("machine.session/2"));
});

test("hybrid browser session tokens authenticate their full scope", async () => {
  const { generateBrowserKeypair } = await import("../lib/mesh-crypto.ts");
  const client = await generateBrowserKeypair();
  const { cipherText: encapsulation, sharedSecret } = xwing.encapsulate(client.pub);
  const wrapKey = Buffer.from(hkdfSync(
    "sha256",
    sharedSecret,
    Buffer.concat([encapsulation, client.pub]),
    "mezair/recipient-seal/xwing/v2",
    32,
  ));
  const nonce = randomBytes(12);
  const principal = {
    kind: "dashboard",
    accountId: "account-1",
    sourceBrowserId: "browser-1",
    grantId: "grant-1",
  };
  const associatedData = browserMachineSessionTokenAssociatedData({
    accountId: "account-1",
    principal,
    machineId: "machine-1",
    endpointGeneration: "generation-1234567890",
    sessionId: "session-1",
  });
  const token = Buffer.alloc(32, 9);
  const cipher = createCipheriv("aes-256-gcm", wrapKey, nonce);
  cipher.setAAD(Buffer.from(associatedData));
  const ciphertext = Buffer.concat([cipher.update(token), cipher.final(), cipher.getAuthTag()]);
  const sealed = {
    enc: "xwing-hkdf-sha256-aes-256-gcm-v2",
    ephPub: Buffer.from(encapsulation).toString("base64"),
    nonce: nonce.toString("base64"),
    ct: ciphertext.toString("base64"),
  };
  const sessionId = "session-1";
  const opened = await openBrowserMachineSessionToken(sealed, client.priv, client.pub, associatedData, sessionId);
  assert.equal(opened?.sessionId, "session-1");
  assert.deepEqual(opened?.sessionToken, new Uint8Array(token));
  assert.equal(await openBrowserMachineSessionToken(
    sealed, client.priv, client.pub, associatedData.replace("machine-1", "machine-2"), sessionId,
  ), null);
  assert.equal(await openBrowserMachineSessionToken(
    { ...sealed, enc: "x25519-aes-256-gcm" },
    client.priv, client.pub, associatedData, sessionId,
  ), null);
});

// draft-connolly-cfrg-xwing-kem-11, Appendix C, first vector.
test("X-Wing matches the draft shared-secret test vector", () => {
  const seed = fromHex("7f9c2ba4e88f827d616045507605853ed73b8093f6efbc88eb1a6eacfa66ef26");
  const coins = fromHex(
    "3cb1eea988004b93103cfb0aeefd2a686e01fa4a58e8a3639ca8a1e3f9ae57e235b8cc87" +
    "3c23dc62b8d260169afa2f75ab916a58d974918835d25e6a435085b2",
  );
  const { publicKey, secretKey } = xwing.keygen(seed);
  const { cipherText, sharedSecret } = xwing.encapsulate(publicKey, coins);
  assert.equal(toHex(sharedSecret), "d2df0522128f09dd8e2c92b1e905c793d8f57a54c3da25861f10bf4ca613e384");
  assert.deepEqual(xwing.decapsulate(cipherText, secretKey), sharedSecret);
});

test("browser bootstrap host proof rejects forged keys and altered responses", async () => {
  const dsk = new Uint8Array(Array.from({ length: 32 }, (_, index) => index + 11));
  const response = {
    v: 1,
    sessionId: "session-1",
    sessionToken: { enc: "xwing-hkdf-sha256-aes-256-gcm-v2", ephPub: "ephemeral", nonce: "nonce", ct: "ciphertext" },
    sessionClaims: {
      accountId: "account-1",
      principal: { kind: "dashboard", accountId: "account-1", sourceBrowserId: "grant-1", grantId: "grant-1" },
      machineId: "machine-1",
      endpointGeneration: "generation-1",
      sessionId: "session-1",
    },
    machineId: "machine-1",
    endpointGeneration: "generation-1",
    sessionExpiresAt: "2030-01-01T00:00:00.000Z",
    authorizationValidUntil: "2030-01-01T00:00:00.000Z",
    stream: { epoch: "epoch-1", nextSequence: 1, oldestSequence: 1 },
  };
  const challengeId = "challenge-1";
  const nonce = "nonce-1";
  const hostProof = createHmac("sha256", dsk)
    .update(meshMachineBootstrapHostProofMessage({ challengeId, nonce, response }))
    .digest("base64url");

  assert.equal(
    await verifyBrowserBootstrapHostProof({ dsk, challengeId, nonce, response, hostProof }),
    true,
  );
  assert.equal(
    await verifyBrowserBootstrapHostProof({
      dsk: new Uint8Array(32).fill(9),
      challengeId,
      nonce,
      response,
      hostProof,
    }),
    false,
  );
  assert.equal(
    await verifyBrowserBootstrapHostProof({
      dsk,
      challengeId,
      nonce,
      response: { ...response, authorizationValidUntil: "2031-01-01T00:00:00.000Z" },
      hostProof,
    }),
    false,
  );
});

test("machine stream replay accepts only the next cursor and resnapshots gaps or epoch changes", () => {
  const cursor = { epoch: "epoch-1", sequence: 6 };
  assert.deepEqual(decideBrowserMachineCursor(cursor, { epoch: "epoch-1", sequence: 6 }), { kind: "duplicate" });
  assert.deepEqual(decideBrowserMachineCursor(cursor, { epoch: "epoch-1", sequence: 7 }), {
    kind: "accept",
    cursor: { epoch: "epoch-1", sequence: 7 },
  });
  assert.deepEqual(decideBrowserMachineCursor(cursor, { epoch: "epoch-1", sequence: 9 }), {
    kind: "resnapshot",
    reason: "sequence-gap",
  });
  assert.deepEqual(decideBrowserMachineCursor(cursor, { epoch: "epoch-2", sequence: 1 }), {
    kind: "resnapshot",
    reason: "epoch-changed",
  });
});

test("local session clearing retains remembered machine trust but account clearing removes it", async () => {
  const store = new BrowserWorkspaceKeyStore();
  const accountScope = "workspace-test-account";
  await store.clearAccount(accountScope);
  const pair = xwing.keygen();
  const trust = {
    accountScope,
    accountId: "sync-account",
    trustId: "trusted-machine-123",
    origin: "https://mezair.example",
    targetEnrollmentId: "desktop-123",
    browserPub: Buffer.from(pair.publicKey).toString("base64"),
    privateKey: pair.secretKey,
    proofKey: new Uint8Array(32).fill(9),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    workspaceBindings: [{ workspaceId: "workspace-1", repositoryIds: ["repo-1"] }],
    scopes: ["workspace-read"],
    createdAt: new Date().toISOString()
  };
  const session = {
    accountScope,
    requestId: "request-12345678",
    browserPub: trust.browserPub,
    challenge: "challenge",
    expiresAt: trust.expiresAt,
    origin: trust.origin,
    targetEnrollmentId: trust.targetEnrollmentId,
    trustId: trust.trustId,
    privateKey: pair.secretKey
  };

  assert.equal(await store.saveTrust(trust), "memory");
  assert.equal(await store.save(session), "memory");
  store.clearSessionMemory(accountScope);
  assert.equal(await store.load(accountScope, session.requestId), null);
  assert.equal((await store.loadTrust(accountScope, trust.trustId))?.proofKey[0], 9);

  await store.clearAccount(accountScope);
  assert.equal(await store.loadTrust(accountScope, trust.trustId), null);
});

test("browser approvals keep commands, policy and origin separate across sessions", async () => {
  const { approvalView, parseApproval } = await import("../components/workspace/approval.ts");
  const request = parseApproval({
    sessionId: "one", requestKey: "123", kind: "command", reason: "Verify changes",
    command: "pnpm test", repoName: "Store", workspaceName: "Demo",
    policy: { risk: "medium", requestedAction: "Run tests", requiresFullReview: false }
  });
  const view = approvalView(request, "Search");
  assert.equal(view.command, "pnpm test");
  assert.equal(view.detail, "Verify changes");
  assert.equal(view.origin, "Demo · Store · Search");
  assert.equal(view.risk, "medium");
  assert.equal(view.scope, "Run tests");
  assert.equal(view.reviewInDesktop, undefined);
  assert.notEqual(view.id, approvalView({ ...request, sessionId: "two" }).id);
  assert.ok(approvalView({ ...request, command: undefined }).reviewInDesktop);
  assert.ok(approvalView(parseApproval({ ...request, policy: { requiresFullReview: true } })).reviewInDesktop);
  assert.equal(parseApproval({ requestKey: "123" }), null);
});

test("activity groups keep replies, user text and failed outcomes visible", async () => {
  const { activityHint, groupActivity, activityTitle, workLabel } = await import("../components/workspace/chat-activity.ts");
  const command = activityHint({type:"command_exec",exitCode:0}, "pnpm build");
  const failure = activityHint({type:"command_exec",exitCode:1}, "pnpm test");
  const rows = groupActivity([
    {id:"1", role:"user", content:"turn_outcome"},
    {id:"2", role:"system", ...command},
    {id:"3", role:"system", ...failure},
    {id:"4", role:"assistant", content:"One test failed."},
    {id:"5", role:"system", ...activityHint({type:"turn_outcome",turnOutcome:"failed"}, "turn_outcome")},
  ]);
  assert.deepEqual(rows.map(row => row.role), ["user","activity","assistant","system"]);
  assert.equal(rows[1].failed, true);
  assert.equal(activityTitle(rows[1].steps), "Ran 2 commands");
  const step = {content:"Checking files",createdAt:"2026-12-26T12:00:00Z"};
  assert.equal(workLabel([step], true), "Checking files");
  assert.equal(workLabel([step], false, "2026-12-26T12:10:56Z"), "Worked for 10m 56s");
  assert.equal(rows[3].content, "Run failed");
  assert.equal(activityHint({type:"turn_outcome",turnOutcome:"completed"}, "turn_outcome"), null);
});
