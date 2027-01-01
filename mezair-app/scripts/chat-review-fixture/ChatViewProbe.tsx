import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { RepoIndexProvider } from '../../src/renderer/contexts/RepoIndexContext';
import { sharedPollingCache } from '../../src/renderer/utils/shared-polling-cache';
import { ChatView } from '../../src/renderer/components/chat/ChatView';
import type { ChatEntry } from '../../src/renderer/contexts/ChatContext';
import type { MeshViewChange } from '../../src/shared/sync-runtime';
import type { MezairAPI } from '../../src/shared/ipc-api';
import type { AgentProvider, ReasoningEffort } from '../../src/shared/types';
import '../../src/renderer/styles/global.css';

// Each viewport uses a fresh synthetic draft state in the disposable browser profile.
localStorage.clear();
let copied = '';
let finishOwnershipRead: (() => void) | undefined;
const duplicateName = 'Studio'.repeat(18);
let handoffPhase: 'source-quiescing' | 'unavailable' | undefined;
let finishMove: (() => void) | undefined;
Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: {
    writeText: async (text: string) => {
      copied = text;
    },
  },
});

const attachment = {
  id: 'original-attachment',
  createdAt: 'now',
  kind: 'file',
  name: 'requirements.txt',
  path: '/synthetic/requirements.txt',
  mimeType: 'text/plain',
  size: 12,
} as const;
const persona = {
  id: 'coder',
  name: 'Coder',
  description: 'Test',
  capabilities: { canWriteFiles: true, canReadFiles: true, canRunCommands: true },
};
const repo = { id: 'a', name: 'Synthetic', path: '/synthetic', status: 'ready' };
let rejectSend: ((error: Error) => void) | undefined;
let payload: unknown;
let forks = 0;
let emptyFork = false;
let checkpointMode = false;
let remoteBinding = false;
let checkoutConnected = false;
let firstCommitMade = false;
let reconnected = false;
const remotePrompt = 'Remote request\n' + 'Review this line.\n'.repeat(44);
const remoteError = 'The worker could not use the selected credential.';
const when = '2026-10-12T15:00:00.000Z';
let finishRestore: (() => void) | undefined;
const errors: string[] = [];
const presetSelections: unknown[] = [];
window.addEventListener('error', (event) => errors.push(event.message));
let state: Record<string, unknown>;
let workspaceId = 'ws';
let switchWorkspace: (id: string) => void;
const historyRequests: Array<(titles: string[]) => void> = [];
const meshListeners = new Set<(change: MeshViewChange) => void>();
const handoffChanged = () =>
  meshListeners.forEach((listener) => listener({ areas: ['handoffs'], live: true }));
const noop = () => undefined;
const api = (parts: string[] = []): unknown =>
  new Proxy(noop, {
    get: (_target, key) => api([...parts, String(key)]),
    apply: (_target, _receiver, args) => {
      const method = parts.at(-1)!;
      if (method === 'onMeshViewsChanged') {
        meshListeners.add(args[0]);
        return () => meshListeners.delete(args[0]);
      }
      if (method.startsWith('on')) return noop;
      if (parts.join('.') === 'agentRuns.list')
        return new Promise((resolve) => {
          historyRequests.push((titles) =>
            resolve(
              titles.map((title) => ({
                id: title,
                title,
                source: 'chat',
                status: 'completed',
                startedAt: when,
                changedFileCount: 0,
                evidenceCount: 0,
              })),
            ),
          );
        });
      if (parts.join('.') === 'git.log')
        return Promise.resolve(firstCommitMade ? [{ hash: 'abc' }] : []);
      if (parts.join('.') === 'git.status')
        return Promise.resolve({ files: [{ path: 'first.txt' }] });
      if (checkpointMode && parts.join('.') === 'chat.listCheckpoints')
        return Promise.resolve([
          { messageId: 'message', repoId: 'a', kind: 'turn', createdAt: 'now' },
        ]);
      if (checkpointMode && parts.join('.') === 'chat.previewCheckpoint')
        return Promise.resolve({
          messageId: 'message',
          fingerprint: 'reviewed',
          repos: [
            { repoId: 'a', createdAt: 'now', changes: [{ path: 'file.txt', effect: 'restore' }] },
          ],
        });
      if (checkpointMode && parts.join('.') === 'chat.restoreCheckpoint')
        return new Promise((resolve) => {
          finishRestore = () => resolve({ filesChanged: 1, undoKey: 'synthetic-undo' });
        });
      if (parts.join('.') === 'chat.threadExists') return Promise.resolve(true);
      if (parts.join('.') === 'chat.listThreads')
        return Promise.resolve(['source', 'branch', 'other', 'fresh'].map((id) => ({ id })));
      if (parts.join('.') === 'settings.get')
        return Promise.resolve({
          codexMode: 'workspace-auto',
          chatBusyEnter: 'guide',
          chatLayout: 'standard',
          enabledLlmProviders: ['codex'],
          llmProvider: 'codex',
        });
      if (parts.join('.') === 'syncRuntime.hasRemoteChatBinding')
        return Promise.resolve(remoteBinding);
      if (parts.join('.') === 'workspace.repoDefinitions')
        return Promise.resolve([
          { portableId: 'p', mappedRepoId: checkoutConnected ? repo.id : null },
        ]);
      if (parts.join('.') === 'syncBackend.status')
        return Promise.resolve({ backendId: 'backend' });
      if (parts.join('.') === 'syncRuntime.status')
        return Promise.resolve({
          backends: [],
          meshHosts: [],
          datasetEpoch: 'epoch',
          auth: {
            state: reconnected ? 'signed-in' : 'signed-out',
            accountId: 'account',
            enrollmentId: 'this-device',
          },
        });
      if (parts.join('.') === 'syncRuntime.getSessionMeshState') {
        const local = { ownership: null, handoff: null };
        if (args[0] === 'pending-session')
          return new Promise((resolve) => {
            finishOwnershipRead = () =>
              resolve({
                ownership: { state: 'owned', generation: 1, ownerEnrollmentId: 'worker' },
                handoff: null,
              });
          });
        if (handoffPhase) {
          return Promise.resolve({
            ownership: { state: 'relinquished', generation: 1, ownerEnrollmentId: 'this-device' },
            handoff:
              handoffPhase === 'unavailable'
                ? 'unavailable'
                : {
                    state: handoffPhase,
                    sourceEnrollmentId: 'this-device',
                    targetEnrollmentId: 'enr_123456',
                  },
          });
        }
        return Promise.resolve(local);
      }
      if (parts.join('.') === 'syncRuntime.initiateSessionHandoff') {
        return new Promise((resolve) => {
          finishMove = () => resolve({ ok: true });
        });
      }
      if (parts.join('.') === 'syncRuntime.meshDeviceRoster')
        return Promise.resolve([
          { enrollmentId: 'worker', displayName: 'Studio', trustState: 'trusted' },
          { enrollmentId: 'enr_123456', displayName: duplicateName, trustState: 'trusted' },
          { enrollmentId: 'enr_654321', displayName: duplicateName, trustState: 'trusted' },
        ]);
      if (parts.join('.') === 'cloudAgentSettings.get') return Promise.resolve({ providers: [] });
      if (parts.join('.') === 'syncRuntime.listRemoteChats')
        return Promise.resolve([
          {
            id: 'remote-thread',
            workspaceId: 'ws',
            sourceThreadId: 'source',
            sourceSessionId: 'synthetic-session',
            targetEnrollmentId: 'worker',
            target: 'device',
            provider: 'codex',
            state: 'failed',
            credentialChoice: 'target-local',
            permissionMode: 'read-only',
            model: 'gpt-6.1-sol',
            createdAt: when,
            updatedAt: when,
            error: remoteError,
            turns: [
              {
                id: 'remote-a',
                prompt: remotePrompt,
                response: 'Remote **answer**.',
                responseTruncated: true,
                state: 'completed',
                createdAt: when,
              },
              {
                id: 'remote-b',
                prompt: 'Next request',
                state: 'failed',
                error: remoteError,
                createdAt: when,
              },
            ],
          },
        ]);
      if (method.startsWith('get')) return Promise.resolve(null);
      return Promise.resolve([]);
    },
  });
window.mezair = api() as MezairAPI;
Object.assign(window, {
  __chatViewProbe: {
    read: (hook: string) =>
      hook === 'useWorkspace'
        ? {
            repos: [repo],
            activeWorkspace: {
              id: workspaceId,
              name: 'Synthetic workspace',
              repos: [repo],
              definitionState: workspaceId === 'checkout' ? 'needs-setup' : 'ready',
            },
            workspaceAccessDefault: 'workspace-auto',
            setWorkspaceAccessDefault: noop,
            featureAvailability: { chatEnabled: true, repoFeaturesEnabled: true },
            activeScaffoldSession: null,
          }
        : state,
  },
});

function Probe() {
  [workspaceId, switchWorkspace] = useState('ws');
  const [thread, setThread] = useState('source');
  const [attached, setAttached] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const needsRepo =
    (thread === 'unattached' && !attached) || (thread === 'interrupted' && !recovered);
  const [busy, setBusy] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [workItemMode, setWorkItemMode] = useState(false);
  const [reasoning, setReasoning] = useState<ReasoningEffort>('medium');
  const [slider, setSlider] = useState(false);
  const [followUpStage, setFollowUpStage] = useState(0);
  const original: ChatEntry = {
    kind: 'user',
    content: 'Original request',
    id: 'message',
    attachments: [attachment],
  };
  const answer: ChatEntry = { kind: 'assistant', content: 'Original answer.', phase: 'final' };
  const followUp: ChatEntry = {
    kind: 'user',
    content: 'Queued review request',
    id: 'follow-up',
    deliveryIntent: 'queue',
    delivery: followUpStage === 3 ? 'delivered' : 'queued',
  };
  const entries =
    followUpStage === 3
      ? [original, answer, followUp]
      : [original, ...(followUpStage ? [followUp] : []), ...(followUpStage === 2 ? [answer] : [])];
  const threadRecord = (id: string) => ({
    id,
    title: id,
    workspaceId: 'ws',
    repoIds:
      (id === 'unattached' && !attached) || (id === 'interrupted' && !recovered) ? [] : ['a'],
    checkoutLocked: id === 'interrupted',
    messageCount: id === 'interrupted' ? 0 : 1,
    personaId: 'coder',
    ...(workItemMode
      ? { workItemId: 'w1', workItemProvider: 'github', workItemTitle: 'Synthetic work item' }
      : {}),
    createdAt: 'now',
    updatedAt: 'now',
  });
  state = {
    personas: [persona],
    activePersona: persona,
    entries: thread === 'other' || thread === 'interrupted' ? [] : entries,
    repos: [repo],
    activeRepos: needsRepo ? [] : thread === 'unattached' ? [{ ...repo, branchCount: 0 }] : [repo],
    attachFirstRepo: async (selected: typeof repo) =>
      thread === 'interrupted'
        ? setRecovered(selected.id === repo.id)
        : setAttached(selected.id === repo.id),
    activeArtifacts: [],
    selectedGovernanceDocs: [],
    scaffoldModeActive: false,
    scaffoldStatus: null,
    error: null,
    threads: ['source', 'branch', 'other', 'fresh'].map(threadRecord),
    activeThread: threadRecord(thread),
    activeThreadId: thread,
    isTemporaryChat: false,
    chatLayout: workItemMode ? 'workitems' : 'standard',
    sideQuestion: null,
    historyReady: true,
    historyHasEarlier: false,
    historyLoadingEarlier: false,
    model: 'gpt-6.1-sol',
    modelProvider: 'codex',
    modelOptions: [
      {
        id: 'gpt-6.1-sol',
        label: 'Sol',
        description: 'Synthetic model',
        provider: 'codex',
        serviceTiers: [],
        supportedReasoningEfforts: ['low', 'medium', 'high'],
        defaultReasoningEffort: 'medium',
      },
    ],
    modelPickerPreferences: {
      style: slider ? 'slider' : 'dropdown',
      presets: [
        {
          id: 'quick',
          label: 'Quick',
          provider: 'codex',
          model: 'gpt-6.1-sol',
          reasoningEffort: 'low',
        },
        {
          id: 'everyday',
          label: 'Everyday',
          provider: 'codex',
          model: 'gpt-6.1-sol',
          reasoningEffort: 'medium',
        },
        { id: 'offline', label: 'Unavailable preset', provider: 'cursor', model: 'missing' },
        {
          id: 'deep',
          label: 'Deep work',
          provider: 'codex',
          model: 'gpt-6.1-sol',
          reasoningEffort: 'high',
        },
      ],
    },
    reasoningLevel: reasoning,
    reasoningOptions: ['low', 'medium', 'high'],
    collaborationMode: 'default',
    session:
      thread === 'interrupted'
        ? null
        : {
            id: thread === 'pending' ? 'pending-session' : 'synthetic-session',
            repoId: needsRepo ? undefined : 'a',
            appThreadId: thread === 'resolving' ? 'source' : thread,
            personaId: 'coder',
            provider: 'codex',
            status: busy ? 'busy' : 'ready',
            queuedSendCount: followUpStage === 1 || followUpStage === 2 ? 1 : 0,
            capabilities: { followUp: { queue: true, guide: true } },
          },
    busy,
    liveThreadStatuses: {},
    activePlan: null,
    agentUIIntents: [],
    activeGoal: null,
    forkThread: async () => {
      forks++;
      if (emptyFork) return null;
      setThread('branch');
      return 'branch';
    },
    startNewSession: async () => {
      if (workItemMode) return undefined;
      setThread('fresh');
      return 'fresh';
    },
    selectThread: async (id: string) => setThread(id),
    send: async (text: string, attachments: unknown[]) => {
      if (thread === 'interrupted') {
        payload = { text, thread, recovered };
        return true;
      }
      payload = { text, attachments, thread };
      return new Promise<boolean>((_resolve, reject) => {
        rejectSend = reject;
      });
    },
    setSelectedGovernanceDocs: noop,
    setActiveRepos: noop,
    setModel: (model: string, provider: AgentProvider, effort?: ReasoningEffort) => {
      presetSelections.push({ model, provider, effort });
      if (effort) setReasoning(effort);
    },
    setReasoningLevel: noop,
    setCollaborationMode: noop,
    stopSession: noop,
    interrupt: noop,
    invalidateThreadAccess: async () => undefined,
  };
  return (
    <MemoryRouter>
      <RepoIndexProvider>
        <main className="h-screen bg-bg-primary text-text-primary">
          <button onClick={() => setThread('source')}>Open original conversation</button>
          <button onClick={() => setThread('other')}>Switch to other conversation</button>
          <button onClick={() => setThread('branch')}>Open recovered branch</button>
          <button onClick={() => setBusy(!busy)}>Toggle thread busy</button>
          <button onClick={() => setFollowUpStage((stage) => (stage + 1) % 4)}>
            Advance queued follow-up
          </button>
          <button onClick={() => setSlider(!slider)}>Toggle simple slider</button>
          <button onClick={() => setWorkItemMode(true)}>Use work-item layout</button>
          <button onClick={() => setGeneration((value) => value + 1)}>Remount chat view</button>
          <ChatView key={generation} userRole="developer" />
        </main>
      </RepoIndexProvider>
    </MemoryRouter>
  );
}
Object.assign(window, {
  chatViewState: () => ({ payload, forks, sendPending: Boolean(rejectSend) }),
  rejectChatViewSend: () => rejectSend?.(new Error('Synthetic provider rejection')),
  async checkChatView() {
    let assertions = 0;
    const frame = () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    const until = async (condition: () => unknown) => {
      const end = Date.now() + 8000;
      while (!condition()) {
        if (Date.now() > end)
          throw new Error(`ChatView state did not settle: ${errors.join('; ')}`);
        await frame();
      }
    };
    const check = (condition: unknown, message: string) => {
      assertions++;
      if (!condition) throw new Error(message);
    };
    const button = (text: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('button')].find(
        (node) => node.textContent?.trim() === text,
      )!;
    const type = (node: HTMLTextAreaElement, text: string) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        node,
        text,
      );
      node.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const turns = () => [...document.querySelectorAll('[data-chat-turn-key]')];
    const openThread = state.selectThread as (id: string) => Promise<void>;
    const activity = () =>
      document.querySelector<HTMLButtonElement>('[aria-label^="Activity panel"]')!;
    const transcriptTop = () =>
      document.querySelector('[data-chat-scroll-container]')!.getBoundingClientRect().top;
    await until(() => button('Move session'));
    const originalTop = transcriptTop();
    // Exercise the real picker, including a lost status read while initiation is pending.
    button('Move session').click();
    const destination = duplicateName + ' · 123456';
    const target = () => document.querySelector<HTMLButtonElement>('button[title$="enr_123456"]');
    await until(target);
    const fits = (element: Element) => element.scrollWidth <= element.clientWidth + 1;
    check(fits(target()!.querySelector('span > span')!), 'Keep duplicate device suffixes visible');
    target()!.click();
    await until(() => button('Move to ' + destination));
    const confirm = button('Move to ' + destination);
    check(fits(confirm.querySelector('span')!), 'Show the complete confirmation label');
    confirm.click();
    await until(() => finishMove);
    handoffPhase = 'source-quiescing';
    handoffChanged();
    await until(() => document.body.innerText.includes('Pausing session'));
    handoffPhase = 'unavailable';
    handoffChanged();
    await until(() => document.body.innerText.includes('Waiting for handoff status'));
    const route = document.querySelector<HTMLElement>('span[title="' + destination + '"]');
    check(!!route && fits(route), 'Keep the submitted destination while the move is pending');
    finishMove!();
    await until(() => document.body.innerText.includes('Session location unavailable'));
    handoffPhase = undefined;
    handoffChanged();
    await until(() => button('Move session'));
    await openThread('resolving');
    await frame();
    check(transcriptTop() === originalTop, 'Keep the row while the new session ID resolves');
    check(!button('Move session'), 'Remove the previous session controls');
    await openThread('pending');
    await until(() => finishOwnershipRead);
    check(transcriptTop() === originalTop, 'Keep the transcript still while ownership loads');
    check(!button('Move session'), 'Do not allow a move until ownership is known');
    finishOwnershipRead!();
    await until(() => document.body.innerText.includes('Session on Studio'));
    check(transcriptTop() === originalTop, 'Keep the transcript still after ownership loads');
    await openThread('source');
    await until(activity);
    activity().click();
    await until(() => button('history'));
    check(historyRequests.length === 0, 'Current must not read run history');
    button('history').click();
    await until(() => historyRequests.length === 1);
    const panelText = () => document.getElementById('activity-panel-content')?.textContent;
    check(panelText()?.includes('Loading run history'), 'History must indicate its first read');
    historyRequests[0](['First workspace run']);
    await until(() => panelText()?.includes('First workspace run'));
    switchWorkspace('second');
    await until(() => historyRequests.length === 2);
    check(
      !panelText()?.includes('First workspace run'),
      'Hide stale runs during workspace changes',
    );
    switchWorkspace('ws');
    await until(() => historyRequests.length === 3);
    historyRequests[2]([]);
    await until(() => panelText()?.includes('No run history'));
    historyRequests[1](['Late second workspace run']);
    await frame();
    check(panelText()?.includes('No run history'), 'Ignore history responses after cleanup');
    activity().click();
    await until(() => !document.getElementById('activity-panel-content'));

    await openThread('interrupted');
    await until(() => button('Attach Synthetic'));
    button('Attach Synthetic').click();
    await until(() => !button('Attach Synthetic'));
    const recoveredComposer = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Chat message"]',
    )!;
    type(recoveredComposer, 'Resume after restart');
    await frame();
    recoveredComposer.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await until(() => payload);
    check(
      (payload as { recovered: boolean }).recovered && state.activeThreadId === 'interrupted',
      'Send in the reopened thread after attaching its first repository',
    );
    payload = undefined;
    await openThread('unattached');
    await until(() => button('Attach Synthetic'));
    button('Attach Synthetic').click();
    const commitLink = () => document.querySelector('a[href$="/git?repo=a&tab=changes"]');
    await until(commitLink);
    check(!button('Attach Synthetic') && state.activeThreadId === 'unattached', 'Attach in place');
    check(document.body.textContent?.includes('Original request'), 'Retain the original request');
    firstCommitMade = true;
    window.dispatchEvent(new Event('focus'));
    await until(() => !commitLink());
    await openThread('source');
    await until(() => state.activeThreadId === 'source');
    // Keep the final turn real while simulating enough earlier history to scroll.
    const viewport = document.querySelector<HTMLElement>('[data-chat-scroll-container]')!;
    const content = viewport.querySelector<HTMLElement>('[data-chat-transcript-content]')!;
    const spacer = document.createElement('div');
    spacer.style.cssText = 'flex: none; height: 2000px';
    content.prepend(spacer);
    const dock = document.querySelector<HTMLElement>('.chat-composer-dock')!;
    const draftBox = dock.querySelector('textarea')!;
    draftBox.focus();
    const surface = getComputedStyle(dock.querySelector('.chat-composer-surface')!);
    check(
      matchMedia('(forced-colors: active)').matches || surface.outlineStyle === 'none',
      'Focus should light the composer edge without a second outline',
    );
    check(
      getComputedStyle(dock).pointerEvents === 'none',
      'Open dock margins must pass input through to the conversation',
    );
    const atEnd = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1;
    const clearsDock = () =>
      turns().at(-1)!.getBoundingClientRect().bottom <= dock.getBoundingClientRect().top;
    viewport.scrollTop = viewport.scrollHeight;
    await frame();
    const collapsed = dock.offsetHeight;
    check(
      viewport.getBoundingClientRect().bottom >= dock.getBoundingClientRect().bottom - 1,
      'The scroll viewport must extend under the whole composer',
    );
    check(clearsDock(), 'The last turn must clear the collapsed composer');
    type(draftBox, 'Line of draft text\n'.repeat(9));
    await until(() => dock.offsetHeight > collapsed);
    await frame(); // ResizeObserver publishes the new inset before paint.
    check(atEnd(), 'Growing the composer must keep the transcript pinned');
    check(clearsDock(), 'Growing the composer at the end must keep the last turn in view');
    viewport.scrollTop = 300;
    const jump = () =>
      document.querySelector<HTMLButtonElement>('[aria-label="Jump to latest messages"]');
    await until(jump);
    check(
      Number(getComputedStyle(jump()!).zIndex) > Number(getComputedStyle(dock).zIndex),
      'Jump to latest must paint above the composer dock',
    );
    check(
      jump()!.getBoundingClientRect().bottom < dock.getBoundingClientRect().top,
      'Jump to latest must stay above the composer',
    );
    type(draftBox, '');
    await until(() => dock.offsetHeight === collapsed);
    await frame();
    check(viewport.scrollTop === 300, 'Shrinking the composer must preserve the reading position');
    jump()!.click();
    await until(atEnd);
    check(clearsDock(), 'Jump to latest must reveal the entire final turn');
    spacer.remove();
    await frame();
    const advance = () => button('Advance queued follow-up').click();
    advance();
    await until(() => turns()[0]?.textContent?.includes('Queued review request'));
    advance();
    await until(() => turns()[0]?.textContent?.includes('Original answer.'));
    const transcript = turns()[0].textContent ?? '';
    check(
      transcript.includes('Queued review request') &&
        transcript.indexOf('Original answer.') < transcript.indexOf('Queued review request'),
      'The prior answer must render above the queued prompt even when it arrives later',
    );
    advance();
    await until(() => turns().length === 2);
    check(
      turns()[0].textContent?.includes('Original answer.') &&
        turns()[1].textContent?.includes('Queued review request'),
      'Delivery must start the follow-up below the completed turn',
    );
    advance();
    await until(() => turns().length === 1);
    localStorage.setItem(
      `mezair:chat-draft:${JSON.stringify(['ws', 'branch', 'coder'])}:attachments`,
      JSON.stringify(
        Array.from({ length: 10 }, (_, i) => ({
          ...attachment,
          id: `slot-${i}`,
          name: `slot-${i}.txt`,
          path: `/synthetic/slot-${i}.txt`,
        })),
      ),
    );
    await until(() => document.querySelector('button[title="Edit and resend"]'));
    const modelTrigger = () =>
      document.querySelector<HTMLButtonElement>('button[aria-label^="Model and run settings"]')!;
    const escapePanel = () =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    modelTrigger().focus();
    modelTrigger().click();
    await frame();
    check(
      document.activeElement?.getAttribute('role') === 'menuitemradio' &&
        document.activeElement?.getAttribute('aria-label') === 'Sol, Codex CLI, medium reasoning',
      'The idle model picker must focus the selected saved model',
    );
    const picker = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
    const preset = (effort: string) =>
      picker().querySelector<HTMLButtonElement>(
        `button[role="menuitemradio"][aria-label="Sol, Codex CLI, ${effort} reasoning"]`,
      )!;
    const chooseView = async (label: string) => {
      button(label).click();
      await frame();
    };
    check(
      button('Simple').getAttribute('aria-checked') === 'true' &&
        !picker().textContent?.includes('Reasoning') &&
        !picker().textContent?.includes('Everyday') &&
        !picker().querySelector('a, input'),
      'Simple must show saved models by their actual names without aliases or advanced controls',
    );
    await chooseView('Advanced');
    check(
      picker().textContent?.includes('Reasoning') && picker().querySelector('a'),
      'Advanced must expose run settings and picker configuration',
    );
    check(
      document.activeElement === button('Advanced'),
      'Switching views must keep focus on the view switch',
    );
    escapePanel();
    await frame();
    modelTrigger().click();
    await frame();
    check(
      button('Advanced').getAttribute('aria-checked') === 'true',
      'Reopening must retain the selected view',
    );
    escapePanel();
    await frame();
    button('Remount chat view').click();
    await frame();
    modelTrigger().click();
    await frame();
    check(
      button('Advanced').getAttribute('aria-checked') === 'true',
      'The view preference must survive a composer remount',
    );
    await chooseView('Simple');
    check(
      !picker().textContent?.includes('Reasoning') && !picker().querySelector('input'),
      'Switching back to Simple must hide advanced settings and model search',
    );
    escapePanel();
    await frame();
    modelTrigger().click();
    await frame();
    picker().querySelector<HTMLButtonElement>('button[aria-disabled="true"]')!.click();
    await frame();
    check(
      picker() && presetSelections.length === 0,
      'Unavailable presets must explain their state without changing the model or closing',
    );
    preset('medium').focus();
    preset('medium').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    );
    await frame();
    check(
      document.activeElement === preset('high') && presetSelections.length === 0,
      'Preset keyboard navigation must skip unavailable choices without selecting them',
    );
    preset('high').click();
    await frame();
    check(
      !picker() &&
        document.activeElement === modelTrigger() &&
        JSON.stringify(presetSelections) ===
          JSON.stringify([{ model: 'gpt-6.1-sol', provider: 'codex', effort: 'high' }]),
      'Choosing a saved preset must apply its model, provider and reasoning, close and restore focus',
    );
    modelTrigger().click();
    await frame();
    check(
      preset('high').getAttribute('aria-checked') === 'true',
      'The selected preset must be marked when reopening',
    );
    await chooseView('Advanced');
    check(
      picker().querySelector('input[aria-label="Search models and providers"]') &&
        !picker().querySelector('[role="menu"]') &&
        picker().textContent?.includes('Reasoning'),
      'Preset users must be able to switch directly to all models and run settings',
    );
    button('Advanced').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }),
    );
    await frame();
    check(
      button('Simple').getAttribute('aria-checked') === 'true' &&
        document.activeElement === button('Simple') &&
        picker().querySelector('[role="menu"]'),
      'Arrow keys must switch back to Simple while retaining switch focus',
    );
    escapePanel();
    await frame();
    button('Toggle simple slider').click();
    await frame();
    modelTrigger().click();
    await frame();
    check(
      document.activeElement?.getAttribute('aria-label') === 'Model preset' &&
        !picker().textContent?.includes('Reasoning') &&
        !picker().querySelector('[role="menu"]'),
      'The alternate simple slider must focus its control and omit advanced run settings',
    );
    await chooseView('Advanced');
    check(
      picker().querySelector('input[aria-label="Search models and providers"]') &&
        !picker().querySelector('input[type="range"]') &&
        picker().textContent?.includes('Reasoning'),
      'Slider users must be able to switch directly to the advanced model browser',
    );
    await chooseView('Simple');
    button('Toggle thread busy').click();
    await frame();
    check(
      !document.querySelector('input[aria-label="Search models and providers"]') &&
        document.querySelector('[role="dialog"]')?.textContent?.includes('Stop the current run'),
      'Starting a run must remove model selection and explain the lock',
    );
    check(
      document.activeElement?.closest('[role="dialog"]'),
      'Starting a run with the model panel open must retain focus in its run settings',
    );
    escapePanel();
    await frame();
    check(
      !document.querySelector('[role="dialog"]') && document.activeElement === modelTrigger(),
      'Escape after the busy transition must close the panel and restore trigger focus',
    );
    modelTrigger().click();
    await frame();
    check(
      document.activeElement?.closest('[role="dialog"]'),
      'Opening run settings while busy must focus an editable setting',
    );
    escapePanel();
    await frame();
    check(
      !document.querySelector('[role="dialog"]') && document.activeElement === modelTrigger(),
      'The busy run settings must remain keyboard dismissible',
    );
    button('Toggle thread busy').click();
    await frame();
    button('Toggle simple slider').click();
    await frame();
    document.querySelector<HTMLButtonElement>('button[title="Edit and resend"]')!.click();
    await frame();
    type(
      document.querySelector<HTMLTextAreaElement>('textarea:not([aria-label="Chat message"])')!,
      'Edited request with attachment',
    );
    await frame();
    button('Toggle thread busy').click();
    await frame();
    check(
      document.querySelector<HTMLTextAreaElement>('textarea:not([aria-label="Chat message"])')
        ?.value === 'Edited request with attachment' &&
        [...document.querySelectorAll<HTMLButtonElement>('button')].find((node) =>
          node.textContent?.includes('Resend ·'),
        )?.disabled,
      'A thread becoming busy must retain the inline edit and disable its submission',
    );
    button('Toggle thread busy').click();
    await frame();
    [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((node) => node.textContent?.includes('Resend ·'))!
      .click();
    await until(() => payload);
    check(forks === 1, 'Edit/resend must fork the original conversation');
    const sent = payload as { text: string; attachments: Array<{ name: string }> };
    check(
      sent.text === 'Edited request with attachment' &&
        sent.attachments[0]?.name === attachment.name,
      'The real ChatView send must retain edited text and original attachments',
    );
    window.dispatchEvent(
      new CustomEvent('mezair:chat-send', {
        detail: { text: 'Second failed action for this branch' },
      }),
    );
    await frame();
    button('Switch to other conversation').click();
    await frame();
    type(
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat message"]')!,
      'Other conversation draft',
    );
    await frame();
    rejectSend!(new Error('Synthetic provider rejection'));
    await frame();
    await frame();
    check(
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat message"]')?.value ===
        'Other conversation draft',
      'A failed send must not inject its prompt into a different composer',
    );
    check(
      !document.querySelector('button[aria-label="Remove requirements.txt"]'),
      'A failed send must not inject its attachments into a different composer',
    );
    button('Open recovered branch').click();
    await until(() =>
      document
        .querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat message"]')
        ?.value.includes('Edited request with attachment'),
    );
    check(
      document.body.textContent?.includes('recovered files are waiting'),
      'Overflow recovery must retain skipped files and explain how to free space',
    );
    const partialRecovery = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Chat message"]',
    )!.value;
    button('Remount chat view').click();
    await frame();
    button('Switch to other conversation').click();
    await frame();
    button('Open recovered branch').click();
    await frame();
    await frame();
    check(
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat message"]')!.value ===
        partialRecovery,
      'Partially restored requests must not append their text again after navigation',
    );
    document.querySelector<HTMLButtonElement>('button[aria-label="Remove slot-0.txt"]')!.click();
    await frame();
    await until(() =>
      document
        .querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat message"]')
        ?.value.includes('Second failed action'),
    );
    check(
      document
        .querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat message"]')
        ?.value.includes('Edited request with attachment'),
      'Every failed action for an inactive conversation must be recovered in order',
    );
    check(
      document.querySelector('button[aria-label="Remove requirements.txt"]'),
      'Returning to the branch must recover its original attachments',
    );
    check(
      localStorage.getItem(`mezair:chat-draft:${JSON.stringify(['ws', 'other', 'coder'])}`) ===
        'Other conversation draft',
      'The other conversation must retain its own persisted draft',
    );
    const recoveredValue = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Chat message"]',
    )!.value;
    check(
      recoveredValue.indexOf('Edited request') < recoveredValue.indexOf('Second failed action') &&
        recoveredValue.split('Edited request').length === 2,
      'Recovery must preserve request order without repeating text after freeing attachment slots',
    );
    button('Remount chat view').click();
    await frame();
    await frame();
    check(
      document.querySelector('button[aria-label="Remove requirements.txt"]'),
      'Recovered attachments must survive a composer remount',
    );
    document.querySelector<HTMLButtonElement>('button[title="Edit and resend"]')!.click();
    await frame();
    type(
      document.querySelector<HTMLTextAreaElement>('textarea:not([aria-label="Chat message"])')!,
      '',
    );
    await frame();
    const resend = [...document.querySelectorAll<HTMLButtonElement>('button')].find((node) =>
      node.textContent?.includes('Resend ·'),
    )!;
    check(!resend.disabled, 'An attachment-only edited message must remain sendable');
    emptyFork = true;
    resend.click();
    await until(() => (payload as { text: string })?.text === '');
    check(
      (payload as { attachments: unknown[] }).attachments.length === 1,
      'Attachment-only resend must carry the retained attachment through ChatView',
    );
    check(
      (payload as { thread: string }).thread === 'fresh',
      'Editing the first message must send to the explicitly created new thread',
    );
    rejectSend!(new Error('Finish attachment-only probe'));
    await frame();
    await frame();
    checkpointMode = true;
    button('Open original conversation').click();
    await frame();
    await frame();
    button('Remount chat view').click();
    await frame();
    await frame();
    document.querySelector<HTMLButtonElement>('button[title="Edit and resend"]')!.click();
    await frame();
    type(
      document.querySelector<HTMLTextAreaElement>('textarea:not([aria-label="Chat message"])')!,
      'Source-bound edit',
    );
    await frame();
    const sourceForks = forks;
    [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((node) => node.textContent?.includes('Resend ·'))!
      .click();
    await until(() => button('Rewind 1 file'));
    button('Rewind 1 file').click();
    await until(() => finishRestore);
    button('Switch to other conversation').click();
    await frame();
    finishRestore!();
    await frame();
    await frame();
    check(
      forks === sourceForks,
      'Navigation during rewind must never fork the destination conversation',
    );
    button('Open original conversation').click();
    await until(() =>
      document
        .querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat message"]')
        ?.value.includes('Source-bound edit'),
    );
    check(
      document.querySelector('button[aria-label="Remove requirements.txt"]'),
      'Interrupted resend must retain its source-scoped text and attachment',
    );
    document
      .querySelector<HTMLButtonElement>('button[aria-label="Remove requirements.txt"]')!
      .click();
    button('Use work-item layout').click();
    await frame();
    const composer = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Chat message"]',
    )!;
    type(composer, '/new');
    await frame();
    composer.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await frame();
    await frame();
    check(
      composer.value === '/new' && state.activeThreadId === 'source',
      'A blocked /new must retain its draft in the work-item conversation',
    );
    remoteBinding = true;
    button('Remount chat view').click();
    await until(() => document.body.textContent?.includes('This remote chat is disconnected.'));
    const remoteDraft = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Chat message"]',
    )!;
    const previousPayload = payload;
    type(remoteDraft, 'Hold this draft');
    await frame();
    remoteDraft.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await frame();
    check(
      remoteDraft.value === 'Hold this draft' && previousPayload === payload,
      'A reopened remote thread without Sync must keep drafts editable and block local sends',
    );
    reconnected = true;
    await sharedPollingCache.refresh('chat-run-target:sync-scope:0');
    await until(() => document.body.innerText.includes('Remote answer.'));
    const remote = [
      ...document.querySelectorAll<HTMLElement>('section[aria-label="Chat turn"]'),
    ].find((node) => node.innerText.includes('Remote answer.'))!;
    check(remote.querySelector('time')?.dateTime === when, 'Remote requests retain the send time');
    const expand = remote.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
    check(
      expand?.textContent?.includes('Show full request'),
      'Collapse long remote prompts just like local ones',
    );
    expand!.click();
    await frame();
    check(expand!.getAttribute('aria-expanded') === 'true', 'Remote prompts expand on request');
    check(remote.innerText.includes('cut short'), 'Keep the response truncation notice');
    check(
      !remote.querySelector('[title="Edit and resend"],[title="Regenerate"],[title="Branch"]'),
      'Remote turns cannot trigger local mutations',
    );
    const alerts = [...document.querySelectorAll('[role="alert"]')].filter(
      (node) => node.textContent === remoteError,
    );
    check(alerts.length === 1, 'Announce a remote failure once');
    const copy = remote.querySelectorAll<HTMLButtonElement>('button[aria-label="Copy"]');
    check(copy.length === 2, 'Offer Copy on both remote messages');
    copy[0].click();
    await frame();
    check(copied === remotePrompt, 'Copy the full remote request');
    copy[1].click();
    await frame();
    check(copied === 'Remote **answer**.', 'Copy the original Markdown reply');
    // The last missing repository can be mapped while a persona preference
    // still leaves the workspace itself in needs-setup.
    remoteBinding = false;
    switchWorkspace('checkout');
    button('Remount chat view').click();
    await frame();
    document.querySelector<HTMLButtonElement>('button[aria-label^="Chat setup:"]')!.click();
    const runOnPicker = () =>
      document.querySelector<HTMLSelectElement>('select[aria-label="Run on"]');
    await until(
      () => runOnPicker()?.querySelector('option[value="worker"]') && !runOnPicker()?.disabled,
    );
    runOnPicker()!.value = 'worker';
    runOnPicker()!.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => document.body.innerText.includes('Set up checkouts'));
    checkoutConnected = true;
    window.dispatchEvent(new Event('mezair:workspaces-changed'));
    await until(() => !document.body.innerText.includes('Set up checkouts'));
    check(runOnPicker()?.value === 'worker', 'Recheck mappings without losing the selected worker');
    return { passed: true, assertions };
  },
});
createRoot(document.getElementById('root')!).render(<Probe />);
