# Mezair Drive Mode voice experience

**Proposed first release** · iPhone companion · CarPlay Voice Based Conversation

A driver should be able to ask what needs attention, ask a follow-up and leave a note for later
without reading the screen or unlocking the phone. Use all workspaces on the active Mac for status.
Choose a destination on the iPhone only for optional notes. Keep the feature opt-in behind `MEZAIR_ENABLE_CARPLAY`.

## A typical drive

The first control on Mezair’s CarPlay screen is **Talk to Mezair**. Selecting it starts a short
listening cue. The parked setup teaches the cue. In the car, Mezair listens immediately after it. In
this example the driver has named the workspace “Studio.”

> **Driver** — “What needs my attention?”
>
> **Mezair** — “One request needs desktop review. Two sessions are running.”
>
> **Driver** — “Can you approve it?”
>
> **Mezair** — “Review that on your Mac. I can take a note for you.”
>
> **Driver** — “Take a note. Check the deployment config before lunch.”
>
> **Mezair** — “Studio note. ‘Check the deployment config before lunch.’ Say ‘save it’ or ‘cancel’.”
>
> **Driver** — “Save it.”
>
> **Mezair** — “Saved to Workspace Notes.”

This saves plain text. If someone asks for a timed reminder, say “I can’t send reminders. Would you
like a note instead?”

## What ships first

- **Ask about progress.** Answer questions about running sessions and pending reviews. Support
  follow-ups like “How many need the desktop?” Count sessions by their own status and requests by
  their own IDs. Never present an agent error as a failed CI check.
- **Capture a thought.** Let the driver dictate one short note, correct it, save it or discard it.
  Confirm both the destination and a brief read-back. A correction replaces the draft and requires
  fresh confirmation. Only acknowledge success after the paired host returns the saved note.
- **Control the conversation.** Support “repeat”, “shorter”, “cancel” and “end”. “Stop” ends the
  voice interaction. It never interrupts an agent. Only “save it” or “save note” can confirm a
  pending draft. A vague “yes” has no effect.
- **Keep consequential work on the Mac.** Remove the existing one-tap interrupts and approval
  actions from the voice-category CarPlay home screen. Exclude approval decisions, shell commands,
  repository edits, agent prompts and deployments from the in-car conversation. Keep the existing
  Siri shortcuts separate and verify that starting Drive Mode cannot replay a pending shortcut. Keep
  existing iPhone and desktop controls unchanged.
- **Consider next.** Add “Interrupt this turn” only after the host can recheck the exact active turn
  at confirmation time. It cannot promise resume. “Prepare handover” starts the `ship-handoff`
  workflow, so defer it until workflow scope, cost, confirmation and duplicate protection are
  explicit.

## Interaction and audio

Apple expects the main template to start a
[voice conversation](https://developer.apple.com/documentation/carplay/voice-based-conversation).
Follow the
[CarPlay Developer Guide](https://developer.apple.com/download/files/CarPlay-Developer-Guide.pdf#page=9)
for the iOS 26.4 minimum, voice-first launch, microphone indicator and audio-session rules. Preserve
the regular phone app on older iOS versions.

1. **Set up while parked.** On the iPhone, connect to the Mac, enable Drive Mode,
   review what can be spoken aloud, grant microphone and speech permissions and try a sample
   question. Support
   [locked-phone operation](https://developer.apple.com/design/human-interface-guidelines/carplay)
   throughout. If setup is incomplete, leave the microphone off and show “Finish Drive Mode setup on
   your iPhone when parked.”
2. **Start deliberately.** Use a minimal `CPListTemplate` with Talk to Mezair first. Present
   [CPVoiceControlTemplate](https://developer.apple.com/documentation/carplay/cpvoicecontroltemplate)
   before capturing audio. Do not listen merely because a car connects. Use the system template for
   Listening, Checking, Speaking and Confirming. Speak answers without rendering transcripts,
   responses, logs or images.
3. **Keep turns short.** Aim for one or two sentences and one question at a time. Stop capture
   before speaking. Cue each new listening window. Allow five seconds to begin a follow-up or
   confirmation. End on silence without a nagging prompt. After one unsuccessful clarification, end
   the turn. Provide a visible exit throughout and stop speech immediately on dismissal.
4. **Yield to the car.** Use a native Swift coordinator to own the audio session and handle
   [interruptions](https://developer.apple.com/documentation/avfaudio/avaudiosession/interruptionnotification),
   route changes and scene disconnects. Activate audio only while talking or listening. Respect
   navigation prompts. On a call, Siri takeover, disconnect or loss of the active scene, stop input
   and playback, release audio, cancel pending confirmations and discard late replies. Require a
   deliberate restart. Test with music, navigation and a locked phone.

### How it should sound

Lead with what needs attention. Use the driver’s language, speak numbers naturally and skip
technical terms, greetings and success chimes. Use one quiet cue when the microphone opens, paired
with a visible state change. Let the system handle volume and routing.

- **Nothing waiting** — “No requests need you. Two sessions are running.”
- **Follow-up** — “And how many are blocked?” → “Three sessions are waiting on five requests.”
- **Slow response** — “Checking your Mac.” Say it once after two seconds. End the wait after eight
  seconds and use the offline response.
- **End** — On “stop” while listening or dismissal at any time, release audio immediately. No
  closing monologue.

## Data and action boundaries

**Use the existing companion connection.** The generated Swift scene currently talks directly to
`/api/carplay` and caches connection data in the App Group. The TypeScript client already selects
encrypted Mesh or direct pairing. Start with a locked-phone, cold-launch test of the
native-to-companion request path. Route both modes through the existing authenticated client. Never
fall back from account Mesh to a bearer-token request. If the client cannot wake, say the Mac is
unavailable and disable writes. Keep credentials in the app’s secure storage and remove the old
shared-defaults token during migration.

**Keep audio local.** Use local speech recognition and `AVSpeechSynthesizer` for replies. Check
locale and
[on-device support](https://developer.apple.com/documentation/speech/sfspeechrecognitionrequest/requiresondevicerecognition)
before starting. If unavailable, explain the limitation without sending audio to a remote provider.
Request
[speech authorization](https://developer.apple.com/documentation/speech/asking-permission-to-use-speech-recognition)
in the parked setup. Discard recordings, transcripts and unconfirmed notes after the turn. Omit them
from logs and analytics. Only the confirmed note goes to the host.

**Answer from known facts.** Start with a small set of intents and deterministic responses grounded
in the latest Drive snapshot. Check each workspace on the host and sum its counts once. If any
workspace cannot be verified, withhold the summary. Keep only short-lived references to the current workspace,
request or session for follow-ups. Use counts by default. If the user opts in, use short user-chosen
aliases. Never read raw thread titles, approval text, file paths, code, existing notes or secrets
aloud. Read back only the driver’s current draft for confirmation. If natural-language coverage
needs a model, limit it to proposing a typed intent with no tools or agent access. Validate it
locally. Never let model output authorize a write.

**Treat disconnection as a normal case.** Refresh at the start of a turn. If the host is offline,
allow only cached counts scoped to the same authenticated host and workspace set from the last 60
seconds. Say “As of 30 seconds ago, two sessions were running.” With older data say “I can’t reach
your Mac. Try again later.” Never use cached data after a permission failure. Ask one clarification
if the workspace or target is ambiguous. Clear context on host or roster changes, sign-out or
unpairing. Require a live host and a matching workspace for notes. A timeout after submission means
“I couldn’t confirm that was saved.” Never replay automatically. Add a host-enforced idempotency key
before allowing retries.

## When a turn goes wrong

- **Partial or noisy speech.** “Did you want a status update or to take a note?” Never act on
  interim recognition results. If the car disconnects during dictation, discard the draft.
- **Correction.** “Replace that with ‘Check the config tomorrow’” replaces the draft and triggers a
  fresh read-back. “Cancel” clears the draft. Once a write has been sent, ending the conversation
  cannot undo it.
- **Read-only pairing.** “I can give you an update, but this connection can’t save notes.” Check
  permission before taking dictation.
- **Someone else speaks.** Treat nearby speech as unverified. Keep the default summary anonymous.
  Enable note capture separately during parked setup and never use speech as authentication.

## Implementation sequence

1. **Prove the native path.** In `mobile/plugins/withMezairDriveModeCarPlay.js`, generate a
   dedicated Swift coordinator and keep the scene delegate small. Replace the list-first entry and
   prevent `reloadRoot` from replacing an active conversation. Exercise start, cancel, disconnect
   and re-entry with a fake host. Add `NSMicrophoneUsageDescription` and
   `NSSpeechRecognitionUsageDescription` to CarPlay-enabled builds and test denial. Prove
   locked-phone startup with the companion suspended or terminated before adding more intents.
2. **Connect read-only questions.** Extend `mobile/lib/drive-mode-bridge.ts` and
   `mobile/contexts/companion-context.tsx` with correlated requests, cancellation and a
   host/workspace generation check. Reuse `mobile/lib/drive-mode-api.ts` for both transports.
   Extract only the confirmed counts and optional aliases needed for speech from
   `CarPlayDriveSnapshot`. The host currently derives blocked counts from approvals and failed
   checks from session errors. Fix those semantics or omit those claims.
3. **Add confirmed note capture.** Recheck authorization and workspace on the host. Require the
   exact workspace ID for voice writes, since the current note service can fall back to the active
   workspace. Keep the Mesh `steer` requirement for note writes and enforce equivalent restrictions
   for direct pairing. Bind a single-use confirmation to the exact draft, host and workspace.
   Enforce a short expiry. Change `createDriveNote` to return the host result. Validate the
   acknowledgement and use a unique request ID to deduplicate at the host. Never queue offline
   writes.
4. **Test before wider use.** Cover stale replies, noisy or partial speech, repeated confirmation, a
   workspace switch mid-turn, revoked access, lost acknowledgements and disconnect during a write.
   Exercise both transports on the registered iPhone in a parked vehicle or CarPlay Simulator,
   including locked launch, interruptions and Bluetooth or wired route changes. Keep the feature
   gated until these pass.

All source paths are relative to `mezair-app/`. Host changes belong in
`src/main/services/mobile-companion.service.ts`, `src/main/services/mesh-host-session.service.ts`
and `src/shared/companion-policy.ts`. Keep authorization in the host. Existing low-risk approval
policy must never become implicit voice consent.

## Pilot exit criteria

- One deliberate action starts a conversation. A status question and follow-up work without a glance
  at the phone.
- Every note requires an explicit confirmation. Cancellation, stale context, ambiguous speech and
  repeated callbacks create zero unintended or duplicate writes.
- No microphone capture outside the active voice template. Calls and disconnects end capture, and
  the previous audio source can resume.
- Proposed targets are a listening cue within 500 ms on a warm start and first spoken feedback
  within two seconds of end-of-speech. Measure warm and cold starts separately. Record timing and
  outcome codes only.
- Demonstrate the actual signed app on CarPlay before describing it as device-tested. A successful
  Xcode build alone cannot prove microphone routing, background execution or head-unit behavior.
