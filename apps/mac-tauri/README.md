# 4C macOS Desktop Shell (`apps/mac-tauri`)

A native macOS desktop shell built on Tauri 2 (Epic #21 Phase 1 / Issue #24). It reuses the existing React frontend build (`web/dist`, referenced as `../../../web/dist` from `src-tauri`) without duplicating frontend code, and lives in its own Cargo workspace isolated from the root workspace.

## Core Capabilities

- **Zero-duplication frontend reuse**: Connects directly to Vite (`http://127.0.0.1:5555/ui/`) in dev mode, and embeds `../../../web/dist` in release builds before switching cleanly to the same-origin Web UI once the daemon is ready.
- **Local Backend** (Menu Bar → **Local Backend**):
  - **Automatic (Shared with CLI)** (default, `auto`): Uses the same `CCCC_HOME` as the CLI (`~/.cccc` by default). 4C first verifies the daemon registered in that folder; if none is running, it launches the bundled `cccc --headless`, which reads saved bind settings and ports (typically `127.0.0.1:8848`). No terminal window required.
  - **External Only** (`external`): Connects without ever starting or stopping the daemon. When `CCCC_DESKTOP_URL` is set, both Automatic and External Only modes use that URL and never fall back to another instance if it is offline.
  - **Standalone Space (Legacy Data)** (`managed_sidecar`): Opens the legacy desktop-only data directory at `~/Library/Application Support/ai.dweb.4c.mac/cccc-home` on isolated ports `18848–18898`. The two data directories stay separate and are never merged automatically. Leaving standalone mode or quitting the app stops only the app-managed standalone backend.
- **Menu bar (`src/tray.rs`) + global wake shortcut (`src/shortcut.rs`) + native notifications (`src/notifications.rs`)**:
  - Shows live `needs-you` counts, backend status, mode switcher, reconnect/restart actions, **Open Logs Folder**, **Check for Updates…**, and **Quit 4C**; menu labels follow macOS system language (English / Simplified Chinese, overridable via `CCCC_LANG`).
  - Default global wake shortcut is `⌘⇧C` (overridable via `CCCC_TAURI_SHORTCUT`).
  - Checks the backend, loads pending items, and syncs badges immediately on launch; polls connectivity every 15s and pending counts every 30s, refreshing immediately on realtime events.
  - Subscribes to `/api/v1/events/stream` (SSE) with fallback polling to deliver deduplicated macOS notifications for new `waiting-approval` and `waiting-reply` items.
- **Client bridge (`src/client_bridge.rs`, `src/secure_store.rs`)**:
  - Depends directly on shared `crates/cccc-client-core` (with `mobile` disabled, zero UniFFI overhead) for multi-host pairing (`pair_remote_host`), macOS Keychain Ed25519 key storage, 401 clock skew handling, local SQLite caching, idempotent offline action queues (`submit_remote_action`), and `mark_remote_read`.
  - Preserves direct loopback discovery, SSE wakeup, and WebView navigation for the local host while deduplicating local and remote `needs-you` snapshots by `host_id`.

## Sharing Groups with the CLI on This Mac

The automatic launch behavior above applies to current source builds. The v0.5.1 release package still falls back to Standalone Space when no backend is found.

- After opening the desktop app, running `cccc groups` in a terminal shows the same groups. Running `cccc` in newer macOS CLI builds prints the Web UI URL and exits if the shared daemon is already running.
- Closing the window or choosing **Quit 4C** leaves the shared backend running. To stop it, run `cccc daemon stop` using the same `CCCC_HOME`. When the backend restarts or upgrades, the desktop app waits for it to return and follows its port. Reopen the app or choose **Reconnect Backend** to start it manually.
- If you use a custom `CCCC_HOME` in the CLI, configure the same path for the desktop app. When launched from Finder or the Dock, 4C reads `PATH` from your login shell so the daemon can locate tools like Codex and Claude Code (other shell variables are not imported). If another instance occupies the port, 4C will not treat it as the current workspace; inspect `local.log` via **Open Logs Folder**.
- Desktop startup uses the CLI single-instance lock and verifies the live instance via the Web readiness endpoint. Standalone Space is strictly opt-in; Automatic mode never falls back to an empty standalone group list on connection failure.

## Switching Between Multiple 4C Hosts

Expand the sidebar and click the product name at the top left (or focus it and press Enter/Space) to open the host menu. This works even without 4C Connect. When the sidebar is collapsed, switch from the macOS **Hosts** menu.

1. Choose **Hosts → Add Host…** (`⌘⇧N`) from the macOS menu bar or the 4C tray icon. Paste a LAN URL, HTTPS URL, one-time Web login link, `cccc://pair` link, or pairing QR JSON. Leave the name blank to use the hostname.
2. Click **Add**. Re-adding an existing address reuses that host, and open windows can re-authenticate with a fresh login link. Device pairing and Web login remain independent.
3. With multiple hosts, both the **Hosts** menu and tray menu show the active host and pending counts. Press `⌘1` for this Mac and `⌘2`–`⌘9` to switch in menu order (number shortcuts are unused when only this Mac is present). Global `⌘⇧C` brings the active host forward.
4. Choose **Manage Hosts…** (`⌘⇧H`) to switch, rename, remove, or open a host in a **New Window** side by side. Removing a host closes its windows and clears its local session and pairing record (revoke server authorization separately in that host's device settings). **Quit 4C** exits the desktop shell while leaving external daemons running.

When multiple hosts are configured, live thumbnails appear along the left edge of the window with each host's name and pending count. Click one to bring it forward; move the pointer to the left screen edge to reveal collapsed thumbnails. Drag vertically to reorder (persisted across restarts), hide an individual host via its top-right button (restore in **Manage Hosts…**), or toggle all thumbnails with **Hosts → Show Other Hosts on Left**. Thumbnails capture live WebViews in memory without requiring Screen Recording permission (`src/stage.rs`).

Switching reuses same-position windows without adding a tab bar to chat. This Mac plus up to three recently used remote hosts stay warm in memory; opening more evicts the least recently used remote window. Separate windows opened via **New Window** do not count toward this limit. On macOS 14+, each host uses an isolated WebKit data store shared across its own windows; on macOS 13, remote windows use ephemeral sessions.

Custom host URLs and names are stored in `~/Library/Application Support/ai.dweb.4c.mac/shell-config.json` (scheme, host, and port only; one-time login codes are never persisted). Pairing private keys live in macOS Keychain. Only add trusted hosts and prefer HTTPS over public networks.

## Realtime Voice

When starting realtime voice on a local or HTTPS remote workspace, allow microphone access for both the site and 4C. If previously denied, re-enable 4C under **System Settings → Privacy & Security → Microphone**. The desktop shell does not expose the camera to web pages.

During packaging, Tauri merges the microphone usage description from `src-tauri/Info.plist` into the app bundle; without it, WKWebView hides `navigator.mediaDevices`. Release builds also verify `com.apple.security.device.audio-input` before notarization.

## Updating the Mac App

Signed release builds check for updates once on launch and every 6 hours thereafter. New versions download and verify signatures in the background, then surface an update card at the bottom right of the window. You can also choose **Update to 4C …** or **Check for Updates…** from the **4C** menu or tray icon.

In **Automatic (Shared with CLI)** mode, 4C verifies the local backend's identity, update source, and target version. When a shared or in-place-upgradable official backend passes the keep-agents preflight, the update card offers to update both the app and backend together in one confirmation. Self-compiled backends, custom URLs, and remote hosts are never replaced automatically.

Toggle **4C → Check for Updates Automatically** (also under **Notifications & Menu Bar** in the tray) to disable automatic checks and cards while keeping manual **Check for Updates…** available.

## Local Development & Verification

```bash
# Check and build only the Rust desktop shell (no root Cargo.toml changes)
cd apps/mac-tauri/src-tauri
cargo fmt --check
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
cargo build

# Dev mode with live Vite reload (run `npm run dev` on port 5555 in web/ first)
cargo tauri dev
```

Useful environment variables:

| Variable | Description |
| --- | --- |
| `CCCC_HOME` | Shared data directory with the CLI (default: `~/.cccc`) |
| `CCCC_LANG` | Override desktop menu language (`en` or `zh`) |
| `CCCC_TAURI_MODE` | `auto` / `external` / `managed_sidecar` |
| `CCCC_DESKTOP_URL` | Custom external daemon URL (e.g. `http://127.0.0.1:8848`) |
| `CCCC_TAURI_HOME` | Override standalone sidecar isolated data directory |
| `CCCC_TAURI_CONFIG` | Custom desktop shell config file path |
| `CCCC_TAURI_CLIENT_DB` | Custom ClientCore SQLite cache path |
| `CCCC_TAURI_PORT` | Preferred standalone sidecar port (auto-increments on conflict) |
| `CCCC_BIN` | Explicit path to the `cccc` executable |
| `CCCC_TAURI_SHORTCUT` | Override global wake shortcut (default: `CommandOrControl+Shift+C`) |

## Packaging & Notarization

Run from the repository root on Apple Silicon macOS (requires Xcode, Rust 1.94, Tauri CLI 2.12.6, and Node.js dependencies):

- **Local preview**: `./apps/mac-tauri/scripts/build-dmg.sh` (ad-hoc signed, not submitted to Apple; set `SIDECAR_BIN` to specify the bundled `cccc`).
- **Official release**: Configure Developer ID Application signing and notarization credentials per [Apple Release Checklist](../../docs/guide/apple-release-checklist.md), then run:

```bash
./apps/mac-tauri/scripts/build-dmg.sh --check
node scripts/prepare_rust_web_assets.mjs
cargo build --release --locked --features standalone -p cccc --bin cccc
SIDECAR_BIN="$PWD/target/release/cccc" SKIP_WEB_BUILD=1 \
  ./apps/mac-tauri/scripts/build-dmg.sh --release
```

`--release` submits the signed DMG for notarization and produces `.dmg.sha256` under `src-tauri/target/release/bundle/dmg/` only after notarization, stapling, Gatekeeper, and bundled version checks all pass. Signed update bundles additionally use minisign via `scripts/package-update.sh`.
