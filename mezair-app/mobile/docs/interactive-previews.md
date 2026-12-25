# Interactive Mac previews

The separate 0.8.17 candidate pairs with Companion 2.0.1 build 24. Keep production on 0.8.16 and build 23 until the hosted Mesh allowlist supports both new operations.

## Use

1. Open a workspace on the Mac. In its Preview pane open a web page or start Simulator and wait for the simulator stream.
2. Connect Companion to the same Mac with Control access and select that workspace. Tap **Home → Live preview**.
3. Tap to click, swipe to scroll a page or drag in the simulator, or focus a web field and insert text. Use the simulator’s own software keyboard for native fields. The return and backspace buttons send individual keys. Reload refreshes the Mac page. Pause stops frame requests. Leave the screen to disconnect.

The phone mirrors the one attached Desktop preview. Change the selected preview on Desktop to switch between web and simulator. The phone cannot browse an arbitrary Mac port, start an unattended simulator, or interact with other Mac windows. Input acts on the real page, including any signed-in session. Treat Control access accordingly.

## Rollout and checks

- Deploy and verify the shared machine operation list in the hosted backend before rolling out Desktop. Verify old and new enrollments still discover the host. Old brokers can reject advertisements that contain unknown operations.
- Test read.preview-frame and command.preview-input on direct Mesh and managed relay. Check rejection for dashboard viewers, observe-only and approval-only enrollments, repository-limited sessions, revoked access and other workspaces. Account mode never falls back to paired HTTP.
- Frames are JPEG snapshots at most 150 KB each with a minimum 550 ms pause between polls. Large frames slow polling. Unchanged frames return a small acknowledgment and the delay grows to four seconds. Frame requests and gestures use up to eight concurrent slots independent of normal session capacity. Measure real bandwidth before increasing frequency. Verify long sessions do not exhaust receipt capacity. Input has command receipts. A lost acknowledgment must never cause automatic re-entry.
- On a physical phone verify tap coordinates, text, reload, swipe, rotation and backgrounding with a real web page and a booted simulator. Check replacement, resize and same-address navigation reject stale input. Test an older Mac and a disconnected phone.
