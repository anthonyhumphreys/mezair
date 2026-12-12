# Remote chats and worker providers

## Desktop execution paths

| Destination | Available providers | Controls and boundaries |
| --- | --- | --- |
| This device | Codex, OpenAI, Azure, LLMGateway, Grok Build, Devin, Claude Code, Antigravity | The chosen local adapter owns authentication and approval behavior. Claude Code and Antigravity stay here. |
| Trusted Mesh device | Codex, OpenAI, Azure, LLMGateway, Grok Build/Cursor, Devin | Prepare a pinned checkout, run, review approvals, stop and follow up. Trust, live connection and permission to execute are separate requirements. |
| Mezair Cloud Agents | Same six remote adapters, subject to worker image and credentials | Off by default. Requires an enabled installation, account access and provider setup. Enabling a provider alone does not grant compute. |
| Provider cloud preview | Codex Cloud, Devin Cloud, Claude Code on the web, Grok Build Cloud | Use the provider's account, repository permissions and billing. The controls depend on the provider. |

For a regular chat, choose a provider and access mode, then use **Run on**.
Grok Build and Devin remote sessions cannot enforce read-only access. Keep the
access requirement and choose another compatible provider.

Use **Chat setup → Provider cloud sessions** for independently operated work.
In builds before this dialog, **Grok Build Cloud** appears beside **Run on**.
Provider processing falls outside the encryption boundary between Mezair devices.
Opening the dialog sends no task. **Copy chat draft text** and **Add last
exchange** each copy visible text to the task editor for review. Only the
last question and answer are offered. Check that text before sending. You can
append a completed answer to your unsent chat draft without changing the run
destination. Attachments, approvals and local tools never accompany this action.

| Provider | Controls and requirements |
| --- | --- |
| Codex Cloud | Installed Codex CLI with `exec --cloud` and ChatGPT sign-in. Start a default or saved environment, resume a cloud thread by UUID, read the answer or request an interrupt. |
| Devin Cloud | Installed Devin CLI with `acp --cloud`. Create a session, load recent sessions or resume by ID when supported, read answers and request cancellation. No local tool or filesystem access is granted. |
| Claude Code on the web | Signed-in Claude CLI with `-p --cloud`. Queue a message for an existing web session ID. Check progress and approvals on the web. |
| Grok Build Cloud | Load agents, launch a connected GitHub repository, watch, steer, follow up and cancel. See the dedicated key settings in Sync & Mesh. |

The CLI session list in Desktop is scoped to the current workspace and window.
Copy any needed session ID before closing the window. Closing only the dialog
keeps tracking active. A queue receipt or interrupted connection does not prove
the task has finished. Check with the provider before retrying an uncertain send.

For a second computer, sign in to the same account, unlock encrypted access and
review local items before connecting. Keep a trusted device online or use the
saved recovery code. If code verification is selected, compare the codes on
both devices. On the destination, explicitly enable **Allow this device to run
Mesh jobs**. Check the destination's permissions and repository mappings before
sending work. See [device trust](automatic-device-trust.md).

A fresh cloud worker receives the selected portable workspace definition through
the task envelope. It does not receive the account-wide sync key.

The source first prepares the destination's pinned workspace, then starts the
provider turn there. The destination caps the requested permissions using its
own maximum. A lower maximum applies even when the source asks for full access.
Provider-specific access restrictions still apply; unsupported modes fail
explicitly instead of being broadened.

The chat transcript shows turn state, activity, approval details and the
finished response. Copy a request or a reply just as in a local chat.
A long request expands in place. Approve or deny exact actions there, or stop the current
run. A follow-up runs on the same device and checkout using its verified native
provider session handle. Follow-ups are accepted after the current turn
completes; mid-turn steering and interactive provider questions are not implemented.
If a provider asks a question during a turn, the attempt fails explicitly so
you can respond in a new task. Assistant responses are
bounded to 32,000 characters and a 36,000-byte JSON string budget. Unicode or
escaped text can reach the byte limit first. Task prompts and results travel
in authenticated task envelopes. Credentials use a separate attempt-bound
grant. A worker must advertise `sealed-results-only/v1` before it can run
private jobs. Keep prompts, replies, provider handles and raw errors out of
activity and reports. If an encrypted reply is missing or cannot be opened,
check the remote workspace before repeating the task. A completed operation
can have side effects even when the reply is unavailable.

The controller stores each exact sealed job request before submission and
replays it after reconnecting. Its records are bound to the originating
backend and account. A lost network response does not justify creating a new
turn or silently restarting a conversation.

**Move session** prepares the destination before stopping the source. After
quiescing it captures a checkpoint, transfers ownership and activates a remote
chat. The source transcript shows the resulting run and follow-up controls.
Cross-device continuation uses the checkpoint summary inside the encrypted task
envelope. Same-device follow-ups use native resume. If the first activation fails
after ownership transfers, **Retry on destination** starts a fresh provider turn
from the checkpoint and preserves destination edits. Recovery also retries
submission and chat adoption while connected and after restart.

The generic and Cloudflare worker images install pinned Codex, Cursor and Devin
CLIs. Managed cloud runs support the six remote adapters when available and enabled in
Settings → Sync & Mesh → Cloud agents. Codex is enabled by default; the other
providers require an explicit opt-in. OpenAI and Azure use Codex app-server;
LLMGateway uses the managed Codex adapter. For Codex cloud runs, the default is **Use my Codex login from this device**.
Mezair reads the launching host's `auth.json` from `CODEX_HOME`, or from
`~/.codex` when that variable is unset. It validates an account-auth cache before
submitting a new remote chat and before stopping the source for cloud handoff.
The cache travels inside an encrypted credential grant bound to the selected
trusted worker, exact attempt, fence and lease. It is never a sync entity,
plaintext job input, environment variable, activity message or renderer value.
Credential envelopes allow 128 KiB; the account cache itself is bounded to 64 KiB.

The worker writes the cache to a protected, session-scoped Codex home outside
the repository checkout and forces file credential storage. Codex can refresh
its own copy. Later turns retain that home, refreshed credentials and native
session files; an older host snapshot never overwrites the worker's refreshed
same-account cache. A different account is rejected. Source credentials are
not overwritten or updated from the worker. The cloud copy remains for the
worker lifetime and is removed with environment teardown.

Destination device-code sign-in remains an explicit fallback when the host has
no portable account cache, including when its CLI uses OS keyring storage.
An explicitly selected saved OpenAI API key remains available with separate API
billing. Both host caches and API keys use encrypted grants; a worker waits for
the required grant before spawning. Image builds contain no login state.
Cursor uses a one-time browser connection in Cloud agent settings. The official
Cursor SDK mints a named user API key, with its default 90-day lifetime, that
Mezair stores encrypted using the same secure-storage/vault mechanism as saved
integrations. The key is passed only to the selected live worker attempt. This
uses the user's Cursor plan; standard usage limits and enabled overages apply.
Expired or revoked connections require reconnecting. Disconnect removes Mezair's
saved key; revoke it in Cursor's dashboard to invalidate copies already delivered.

Devin Connect reuses a bounded, validated host CLI `credentials.toml`, or starts
`devin auth login` on the launching host if no login exists. Mezair saves the
connection encrypted. If the CLI cannot finish browser login, the user can run
the documented manual-token flow locally and connect again. Workers use a
protected session data home outside the checkout; the host file is never changed.
Disconnect prevents subsequent grants without signing out the host CLI.

OpenAI, Azure and LLMGateway reuse the saved provider keys after explicit cloud
opt-in. Azure also receives endpoint, deployment and API-version configuration;
LLMGateway retains the chosen devpass/payg catalog mode. Provider grants carry
only the selected provider's credentials, remain encrypted and are bound to the
trusted target, job, attempt, fence and lease. Workers wait for the grant before
spawning. Existing running processes retain credentials already delivered;
disabling a provider prevents new launches and new grants.

Desktop/BYO destinations retain destination-local provider setup. Private repository Git
credentials are not automatically copied from Desktop.

OpenAI documents [copying the account auth cache to headless workers](https://developers.openai.com/codex/auth#fallback-authenticate-locally-and-copy-your-auth-cache)
and [preserving refreshed account credentials on trusted CI runners](https://learn.chatgpt.com/docs/auth/ci-cd-auth).
This launch-host cache flow is the agreed cloud default and supersedes the
initial destination-device-code default recorded earlier on 3 October.
See the [image runbook](../../../cloud/images/mezair-worker/README.md) for runtime
pins, bootstrap channels and vault-key handling.

Live acceptance remains required on two physical devices and the real cloud
image. Test every provider you intend to ship, including authentication,
approval, cancellation, follow-up and source restart during handoff. Record
the candidate commit and results in
[ANV-11](https://linear.app/mezair-stack/issue/ANV-11/run-hosted-sync-staging-acceptance-for-pr-91).

## Verification

- Run `pnpm verify:mesh-devices` with Node-native dependencies. The test
  starts isolated device profiles against a loopback Worker. It checks
  enrollment, wrong-code denial, recovery before approval, selective Sync,
  worker opt-in, an encrypted credential, two read-only turns, failure,
  opt-out and revocation. A local provider double checks the actual prompt
  and grant. For the first turn, the fixture withholds the task key until
  the worker retries the pull. The turn must finish on the original claim.
  HTTP and live frames are scanned for the fixture's private values.
- The same check sends a hosted chat through the local managed binding and
  actual worker image entrypoint. The standalone daemon clones a pinned
  repository over a local SSH substitute. Verify the worker receives no
  account key, skips indexing, returns a sealed reply, suspends after
  simulated inactivity and resumes the same thread with a fresh enrollment
  and vault. Ending the chat releases the slot.
- Run `pnpm build:daemon` and `pnpm verify:daemon-device-auth` for daemon
  startup and device authorization against the local identity fixture.
- Check `pnpm staging:status --ref main` after a protected staging deployment.
  Compare the workflow commit and public descriptor. Account sign-in, two
  physical devices, a real managed worker, private repository access and
  teardown still need independent acceptance.
- Check provider-operated sessions separately. A successful launch and
  follow-up in Codex Cloud establish no access to another provider or to a
  Mezair-managed worker. A Devin quota rejection and a Claude queue receipt
  are distinct from a completed answer.

## Grok Build Cloud provider-hosted runs

In Desktop, use **Grok Build Cloud** beside the chat run picker, or go to **Settings → Sync & Mesh → Cloud agents → Grok Build Cloud**. This opens a separate provider run panel and does not move the current Mezair chat. It does not need Mezair Cloud Agents capacity or a Mesh connection. Grok Build runs the work and applies your provider account's repository access, allowance and billing.

1. Select **Load Grok Build agents** to check access using a saved Cloud key or, if no separate key is saved, an existing Cursor SDK connection. If Grok Build rejects the existing key, create a personal Grok Build key with **Run agents** permission and enter it in the panel. This separately encrypted key does not overwrite the Legacy Cursor SDK worker connection. Removing it disconnects it from Mezair, not from Grok Build, and does not stop any run. Revoke the credential in Grok Build if needed.
2. Select an existing agent and use **Refresh runs** or **Watch run output**. Stopping a watch leaves the remote run going. Refresh to get the final snapshot after expired stream history. Use **Send follow-up** after a turn finishes, or **Steer run (may queue)** to send a message during a live run. Follow-ups and steering can trigger provider usage and repository changes. Refresh before trying again when delivery is uncertain; Mezair does not retry writes automatically.
3. To start a new run, supply a GitHub HTTPS URL already connected in Grok Build, review the task, then use **Confirm Grok Build launch**. Mezair asks the provider not to open a PR or push to the current branch; Grok Build can still push its new branch. **Stop this run…** requires confirmation and does not undo changes that already happened.

Grok Build Cloud uses its own Desktop integration. OpenAI-hosted Codex Cloud
uses the separate Codex tab in Provider cloud sessions. Keep provider
approvals and team policy with the provider. Companion and shared approval
routing are outside this preview. Some Grok Build accounts lack steering.
