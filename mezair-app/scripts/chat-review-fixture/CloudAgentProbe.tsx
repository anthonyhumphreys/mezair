import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import type { CloudInput, CloudOutput } from '../../src/shared/cloud-live';
import type { MezairAPI } from '../../src/shared/ipc-api';
import { useChatRunTarget } from '../../src/renderer/components/chat/useChatRunTarget';
import { CloudLaunchConsent } from '../../src/renderer/components/chat/CloudLaunchConsent';
import { CloudSessionLive } from '../../src/renderer/components/chat/CloudSessionLive';
import { CloudTurnChanges } from '../../src/renderer/components/chat/CloudTurnChanges';
import { ChatRunTargetSelect } from '../../src/renderer/components/chat/ChatRunTargetSelect';
import { HOSTED_CHAT_TARGET } from '../../src/renderer/components/chat/remote-launch';
import '../../src/renderer/styles/global.css';

// Synthetic IPC only. No URLs are opened or repository files touched.
const commit = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const sent: CloudInput[] = [];
const launches: Record<string, unknown>[] = [];
const saves: boolean[] = [];
let listener: ((msg: CloudOutput) => void) | undefined;
window.mezair = {
  syncBackend: { status: async () => ({ backendId: 'fixture' }) },
  cloudAgentSettings: {
    get: async () => ({
      mezairCloudAgentsEnabled: true,
      providers: [{ provider: 'codex', enabled: true }],
    }),
  },
  syncRuntime: {
    status: async () => ({
      meshHosts: [],
      datasetEpoch: '1',
      auth: { accountId: 'owner', enrollmentId: 'me', state: 'signed-in' },
    }),
    listRemoteChats: async () => [],
    onMeshViewsChanged: () => () => {},
    meshDeviceRoster: async () =>
      ['mine', 'unverified', 'expiring'].map((id) => ({
        displayName: 'Worker ' + id,
        enrollmentClass: 'ephemeral',
        enrollmentId: id,
        customerWorker: id !== 'unverified',
        provider: 'vercel-sandbox',
      })),
    listCloudEnvironments: async () => ({
      environments: ['mine', 'unverified', 'expiring'].map((id) => ({
        enrollmentId: id,
        provider: 'vercel-sandbox',
        state: 'running',
        expiresAt: '2030-01-01T12:00:00Z',
        ...(id === 'expiring' ? { reapRequestedAt: '2026-01-01T00:00:00Z' } : {}),
      })),
    }),
    hasRemoteChatBinding: async () => false,
    getManagedEnvironmentLimits: async () => ({
      availableSlots: 1,
      maxTtlSeconds: 900,
      maxConcurrent: 1,
      routes: ['codex-account', 'mezair-included'],
      allowance: {
        includedRequestsRemaining: 12,
        computeSecondsRemaining: 900,
        includedModel: 'fixture',
        resetsAt: '2030-01-01T00:00:00Z',
      },
    }),
    reviewCloudLaunch: async () => ({
      digest,
      hasBootstrap: false,
      repositories: [{ name: 'private-repo', commit }],
    }),
    createRemoteChat: async (input: Record<string, unknown>) => {
      launches.push(input);
      return {
        ...input,
        id: 'started',
        turns: [],
        state: 'completed',
        environmentId: 'remote-fixture',
      };
    },
    remoteCloudPatch: async (_: unknown, save: boolean) => {
      saves.push(save);
      return save ? 'saved' : '@@ sample @@\n+<em>new</em>';
    },
    onCloudLive: (_: string, receive: (msg: CloudOutput) => void) => {
      listener = receive;
      return () => {
        listener = undefined;
      };
    },
    openCloudLive: async () => true,
    closeCloudLive: async () => {},
    sendCloudLive: async (_: string, input: CloudInput) => {
      sent.push(input);
      return true;
    },
  },
} as unknown as MezairAPI;

let run: ReturnType<typeof useChatRunTarget>;
function Launch() {
  run = useChatRunTarget({
    workspaceId: 'ws',
    threadId: 'thread',
    provider: 'codex',
    model: 'fixture',
    permissionMode: 'read-only',
    reasoningEffort: 'medium',
    ensureThread: async () => 'thread',
  });
  return (
    <>
      <ChatRunTargetSelect run={{ ...run, localOnly: null }} disabled={false} />
      {run.requiresGrant && (
        <CloudLaunchConsent
          run={run}
          destination={run.selectedWorker?.displayName ?? 'Mezair Cloud Agents'}
          agent="Codex"
          mode="read-only"
          grant={null}
        />
      )}
    </>
  );
}
function Connection() {
  const [terminal, setTerminal] = useState(false);
  return (
    <>
      <button onClick={() => setTerminal(true)}>Switch to terminal</button>
      <CloudSessionLive
        key={String(terminal)}
        chatId="chat"
        attemptId={terminal ? 'term' : 'login'}
        terminal={terminal}
      />
    </>
  );
}
const root = createRoot(document.getElementById('root')!);
root.render(<Launch />);
const tick = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
Object.assign(window, {
  async checkCloudAgent() {
    let assertions = 0;
    function check(ok: unknown, description: string) {
      if (!ok) throw new Error(description + ' ' + (run?.error ?? run?.launchError ?? ''));
      assertions++;
    }
    async function until(test: () => unknown, description: string) {
      const deadline = Date.now() + 5000;
      while (!test() && Date.now() < deadline) await tick();
      check(test(), description);
    }
    const text = () => document.body.innerText;
    const button = (label: string) =>
      [...document.querySelectorAll('button')].find((n) => n.textContent === label)!;
    const checkbox = () => document.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    await until(() => run?.hostedAgentsEnabled, 'Hosted choices are visible');
    const select = document.querySelector('select')!;
    await until(
      () => run.devices.length === 1 && run.devices[0].enrollmentId === 'mine',
      'Only verified live workers',
    );
    select.value = 'mine';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await until(
      () =>
        run.review &&
        !run.launchError &&
        text().includes('Vercel account pays') &&
        text().includes('expires at'),
      'Customer worker expiry and payer',
    );
    checkbox().click();
    await tick();
    check(run.grantApproved, 'Record customer consent');
    select.value = HOSTED_CHAT_TARGET;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => run.review && !run.launchError && checkbox(), 'Pinned review');
    check(
      text().includes('private-repo') &&
        text().includes(commit.slice(0, 12)) &&
        text().includes('15 min'),
      'Commit and compute limit',
    );
    check(run.credential === 'codex-account' && !checkbox().checked, 'Default worker sign-in');
    check(!(await run.send('Review')) && !launches.length, 'Require consent');
    checkbox().click();
    await tick();
    check(run.grantApproved, 'Record consent');
    run.setCredentialChoice('mezair-included');
    await tick();
    check(!run.grantApproved && !checkbox().checked, 'Changing payer clears consent');
    check(
      text().includes('12 requests') && text().includes('OpenAI API project'),
      'Funding disclosure',
    );
    checkbox().click();
    await tick();
    await run.send('Review');
    check(
      launches.length === 1 &&
        launches[0].reviewedPin === digest &&
        launches[0].reviewedTtlSeconds === 900 &&
        launches[0].credentialChoice === 'mezair-included' &&
        launches[0].grantApproved === true,
      'Carry reviewed terms to main',
    );
    root.render(<Connection />);
    await until(() => listener, 'Private connection');
    listener!({ kind: 'connected' });
    listener!({
      kind: 'device',
      verificationUrl: 'https://auth.openai.com/codex/device',
      userCode: 'ABCD-5678',
    });
    await until(() => text().includes('ABCD-5678'), 'Live-only sign-in');
    button('I signed in').click();
    await tick();
    check(
      sent.some((v) => v.kind === 'consent' && v.approved),
      'Send consent',
    );
    listener!({ kind: 'disconnected' });
    await tick();
    check(!text().includes('ABCD-5678'), 'Clear a disconnected login');
    button('Switch to terminal').click();
    await tick();
    listener!({ kind: 'connected' });
    await tick();
    check(
      document.querySelector('.xterm') && text().includes('Private terminal connected'),
      'Native terminal',
    );
    listener!({ kind: 'output', data: 'temporary terminal output' });
    await tick();
    root.render(
      <CloudTurnChanges
        chatId="ch"
        turnId="t"
        review={{
          omitted: 0,
          patches: [{ commit, repositoryId: 'repo', files: 1, partial: true, artifactId: 'patch' }],
          checks: [{ runner: 'vitest', exitCode: 1 }],
        }}
      />,
    );
    await tick();
    check(
      !listener &&
        !document.querySelector('.xterm') &&
        !JSON.stringify(localStorage).includes('ABCD-5678'),
      'No persisted sign-in or terminal',
    );
    check(
      text().includes('Review incomplete') && text().includes('Failed with exit code 1'),
      'Partial review and failed checks',
    );
    button('View diff').click();
    await tick();
    check(
      text().includes('+<em>new</em>') && !document.querySelector('em') && saves.join() === 'false',
      'Escaped preview only',
    );
    button('Save patch').click();
    await tick();
    check(saves.join() === 'false,true' && text().includes('Patch saved.'), 'Explicit save');
    return { assertions };
  },
});
