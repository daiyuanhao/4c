# CCCC iOS Companion (`apps/ios`)

Native SwiftUI companion client for CCCC (iOS 17+, Swift 6).
Strict companion boundary: no daemon, no local agent runtime, and no transcript pre-fetching.

## Architecture

- **`CCCCCompanionCore`** (Swift Package target):
  - Data contracts aligned 1:1 with Issue #22 (`NeedsYouItem`, `NeedsYouSummary`, `DevicePairingPayload`, `PairingExchangeRequest/Response`, `PushWakePayload`, `IdempotentActionReceipt`).
  - `ClientCoreAdapter` protocol boundary:
    - **`RustClientCoreAdapter`** (enabled automatically when `Frameworks/CcccClientCoreFFI.xcframework` is built): bridges `KeychainSecretStore` to Rust `SecureStore` callbacks (shared App/Extension access group, pure Ed25519 signing without plaintext bearer tokens, 401 clock-skew/identity verification, SQLite offline idempotent queue, `pair(baseUrl:qrPayload:...)`, `markRead`, and push registration).
    - **`LANHTTPClientAdapter`** (automatic fallback on clean checkouts without prebuilt XCFramework): pure Ed25519 request signing with 401 host-identity clock-skew retry, `issue_device_token: false` support, `POST /api/v1/groups/{group_id}/inbox/user/read`, and disk-persisted `OfflineActionQueue`.
    - **`PreviewClientAdapter`** + **`CompositeClientAdapter`** for multi-host isolation and offline preview.
- **`CCCCCompanionUI`** (Swift Package target):
  - Cross-host `Needs You` inbox (`Needs you` / `Working` / `Settled`), host/group filters, search, virtualized `LazyVStack`.
  - Member alerts show the member name. Use **Dismiss alert** on the row or in its details to remove it on this device. This leaves tasks, chat history, approvals and the member's session untouched. The inbox remembers the dismissal across refreshes and app restarts.
  - A notification link that names a specific item only opens that item. If the item is gone, 4C refreshes the inbox and reports that it is unavailable. The app matches an APNs wake by host, type and opaque `wake_id`. A delayed or legacy wake without an exact match shows a generic update with no action buttons and leaves the badge unchanged.
  - The notification extension refreshes only the named host. It adds cached active counts from other paired hosts to the badge. If any required cache is unavailable, the app keeps its last badge until the next full refresh.
  - A confirmed five-hour usage limit shows its reset time in the phone's time zone. Members in the same Group with the same reset time share one notification, with a separate row for each member. Managed agents on an updated host hold new automatic deliveries until reset or session recovery. Already attempted turns are not replayed. Ambiguous errors and generic rate limits do not start a five-hour pause. If a legacy reset time occurs twice during a daylight saving change, the app shows the original alert instead of guessing a reset time.
  - The native Groups list synchronizes archived groups with the inbox for each host. Pending actions and notifications remain available for archived groups.
  - A message link or Chet briefing opens the original Group on its paired host. The app discards legacy cached conversation previews on launch.
  - One-tap Approve/Deny, quick choice chips, typed or dictated replies, and on-demand group context. Dictation may send audio to Apple for speech recognition.
  - AVFoundation QR pairing scanner (auto-reads reachable `base_url` from QR with optional override), host & scope management with isolated single-host revocation, Face ID/Touch ID lock (`LocalAuthentication`), APNs wake-only + interactive notifications (`NEEDS_YOU_APPROVAL` / `NEEDS_YOU_REPLY`) + badge count sync, WidgetKit & ActivityKit Live Activity views.
- **`CCCCCompanion.xcodeproj`**:
  - `CCCCCompanion` (iOS App)
  - `CCCCCompanionNotificationService` (`UNNotificationServiceExtension`: enriches wake-only APNs payloads directly from the paired host)
  - `CCCCCompanionWidgets` (Home Screen / Lock Screen Widget + Dynamic Island / Lock Screen Live Activity)

## Groups and host access

On iPhone use the bottom control to switch between Groups, Chet and Needs you.
On iPad, the inbox stays beside Groups or Chet. Select the host name in Groups
to change hosts, sign in or sign out. Use a one-time login link from the same
host or paste its administrator token. After upgrading, sign in once per host.
The app keeps each login in its private Keychain and clears it when you sign out,
remove the host or the host revokes the device. Device pairing remains separate.

Tap a Group to browse earlier messages, reply, send attachments or open a clone.
The Group menu offers tasks, members and settings. Changing hosts or leaving a
conversation stops its live streams. The device inbox stays available without
an administrator login. For demo and relay-only hosts, the lightweight chat
shows up to 24 messages and supports replies when device scopes permit.
It caches up to eight recent conversations in memory.

## Native Chet on iPhone and iPad

Open **Chet** from the bottom control on iPhone or the inbox sidebar on iPad.
Choose a host and tap a name for its main conversation. Use **+** to create a Chet.
When the host reports that Codex realtime voice is available, tap the phone
beside a name or in the conversation to call that Chet. Otherwise the app
keeps text chat available and hides the call controls.
The session uses that host's existing administrator login in the workspace.
Pairing and inbox permissions by themselves do not grant Chet access.

Sent text appears immediately with a sending indicator. If delivery fails,
tap **Try again** beside that message to resend it with the same request ID.
The response to a previous send leaves your next draft intact.

The app loads contact previews when their rows appear. In an open chat, it
uses the host's history cursor to fetch new messages and catch up after a
burst. Hosts without cursors still return the latest page.

The contact list loads previews as rows appear. While a conversation is open,
the app requests new records using the host's history cursor. It also follows
pages that contain only receipts. Older hosts without a cursor still use the
latest history page.

**Look around** and **Report** appear in the conversation alongside messages
when the host supports briefings. Tap a Group name to open that Group on
the same host. The app asks before discarding an unsent draft. Reports
refresh when you enter the conversation or return to the foreground.
The app uses the selected Chet's `/chet/personal/briefings` endpoint without
requesting personal documents. Older hosts continue to show chat history.

Calls use Codex Voice on the host. The phone requests microphone access when
you place a call. The host bridges 24 kHz mono PCM to the voice provider and
keeps the transcript with the selected Chet. Use **Mute** to pause microphone
transmission and **End** to disconnect. Leaving the app or an audio interruption
ends the call. Named Chets need a host with scoped call support. Update an old
host if prompted. The phone never retries a named call with the default Chet.

Tap the portrait in a conversation or press and hold a name in the Chet
list to choose a coat color. The choice stays on this device, separately for
each host and Chet. The default face has white fur and black eyes. The call
view uses audio levels from the call and respects Reduce Motion.

The app bundles the 12 transparent coats in `App/Bloub` only in the main
iOS app. They were rendered with the Web project's
`@meowsora/bloub-core` 3.0.1 Circle / Plush renderer (768 px WebP, quality
0.91, size 330, scale 1.19, neutral body at time zero, eyes drawn separately
in SwiftUI). The palette uses the dark theme presets plus light Ink for
black. See [the included license](App/Bloub/LICENSE.txt).

### Check a native call

1. With a test administrator and a separate test host, create two Chets.
   Search for one and start a call from the list. Check its name and transcript.
2. Toggle mute and speaker, hang up and call from inside that Chet's conversation.
   Check that the other Chet and the default Chet received no input or transcript.
3. Check microphone denial, an interrupted call, a host without named call support
   and loss of connectivity. A failed call must release the microphone and must
   never start a different Chet.
4. Test a stereo input with sound on only the right channel and switch input
   devices during a call. If capture stops delivering frames, the app tries to
   reconnect the audio engine once. Quiet frames and intentional mute keep the
   call connected. Check that a stalled upload and a failed microphone show
   different messages.

## Building Rust `cccc-client-core` XCFramework (Optional)

Clean checkouts compile out-of-the-box without prebuilt Rust binaries (falling back to `LANHTTPClientAdapter`).
To link the shared Rust `crates/cccc-client-core` UniFFI engine:

```bash
# Install iOS Rust targets once
rustup target add aarch64-apple-ios aarch64-apple-ios-sim

# Build CcccClientCoreFFI.xcframework and stage CcccClientCore.swift
./apps/ios/scripts/build-rust-xcframework.sh
```

`apps/ios/Package.swift` automatically detects `Frameworks/CcccClientCoreFFI.xcframework` and enables `RustClientCoreAdapter` with zero UI changes.

## Signing & APNs Setup

Never commit real Team IDs, provisioning profiles, certificates, or `.p8` keys.
Create `apps/ios/Config/Signing.local.xcconfig` (gitignored) with your Apple Developer settings:

```xcconfig
DEVELOPMENT_TEAM = YOUR_TEAM_ID
CCCC_BUNDLE_ID_PREFIX = com.yourorg.cccc.companion
CCCC_APP_GROUP_ID = group.com.yourorg.cccc.companion
CCCC_KEYCHAIN_GROUP_SUFFIX = com.yourorg.cccc.companion.shared
CCCC_APS_ENVIRONMENT = development
```

## Build & Verify

```bash
# Core unit tests (Ed25519 signing, QR parsing, offline idempotent queue, multi-host isolation, RustClientCoreAdapter bridge)
cd apps/ios && swift test

# Full iOS App + NotificationServiceExtension + WidgetExtension build (iOS Simulator)
xcodebuild -project apps/ios/CCCCCompanion.xcodeproj \
  -scheme CCCCCompanion \
  -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO \
  build
```

### Check workspace navigation on iPhone

Use two test hosts with matching Group IDs. Follow a notification to a specific
message and a Chet briefing to its Group. Check the host, Group and original
message. Switch hosts, sign out and verify only the selected host loses access.
Delay the host’s logout response. Verify that the signed-out state appears
immediately and survives a cold start. After signing in again, reopen the same
Group. Switch tabs and background the app
while watching the test host for leftover event streams. Repeat on iPad with
the inbox alongside the conversation. Verify the inbox still works offline.

### Check Chet search on iPhone

With enough contacts to scroll, go to the last row. Search for a name that
leaves a single match. Try both pasting the whole name and typing it one letter
at a time. The result should appear directly below the search field
with the keyboard still open. Clear the query, scroll to the last row and check
that the call button is reachable above the bottom control. Open a conversation
and return to the directory. Repeat in dark mode.

### Check message layout on iPhone

With the software keyboard open, send a short message and a multiline message
in a test Group and in Chet. The keyboard should stay open. Begin the next draft
before the first receipt arrives and check that the draft remains intact.
In the native fallback chat, use a full 24-message history and a delayed receipt.
The latest bubble should keep its bottom spacing when the server replaces the
temporary message and the oldest row leaves the list.
