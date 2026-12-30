# 4C macOS Desktop Shell (`apps/mac-tauri`)

基于 Tauri 2 的 macOS 原生桌面壳（对齐 Epic #21 Phase 1 / Issue #24），复用仓库现有 React 前端产物（`web/dist`，`src-tauri` 相对路径 `../../../web/dist`），不复制前端代码，且作为独立 Cargo workspace 与主仓库完全隔离。

## 核心能力

- **前端零复制复用**：开发模式热连 Vite（`http://127.0.0.1:5555/ui/`），生产打包直接内嵌 `../../../web/dist` 并在 daemon 就绪后平滑载入同源 Web UI。
- **本机后台**（菜单栏 → 本机后台）
  - **自动（与命令行共用）**（默认，`auto`）。使用与 CLI 相同的 `CCCC_HOME`，默认是 `~/.cccc`。4C 先验证这个目录登记的后台。未运行时，应用会调用随附的 `cccc --headless`，由 CLI 读取保存的监听设置和端口，通常为 `127.0.0.1:8848`。无需预先打开终端。
  - **仅连接已有后台**（`external`）。只连接，不启动或停止后台。显式设置了 `CCCC_DESKTOP_URL` 时，自动模式和仅连接模式都使用指定地址。地址离线时不会切到另一个实例。
  - **独立空间（旧版数据）**（`managed_sidecar`）。打开旧版桌面应用的独立目录 `~/Library/Application Support/ai.dweb.4c.mac/cccc-home`，沿用隔离端口段 `18848–18898`。两套目录各自保留，不会自动合并。离开独立模式或退出应用时，只会停止应用托管的独立后台。
- **菜单栏（`src/tray.rs`）+ 全局唤醒快捷键（`src/shortcut.rs`）+ 原生通知（`src/notifications.rs`）**：
  - 菜单栏实时显示 `needs-you` 待处理计数、状态摘要、模式切换、重新连接后台或重启独立后台、打开日志目录、检查更新与退出；
  - 默认全局唤醒快捷键 `⌘⇧C`（可通过 `CCCC_TAURI_SHORTCUT` 覆盖）；
  - 启动时立即检查后台、读取待办并同步主机角标。随后每 15 秒检查连接，每 30 秒刷新待办，有实时事件时立即刷新。
  - 订阅 `/api/v1/events/stream`（SSE）并结合兜底轮询，对新增的 `waiting-approval` 与 `waiting-reply` 发送去重系统通知。
- **桥接层（`src/client_bridge.rs`、`src/secure_store.rs`）**：
  - 直接以路径依赖接入共享 `crates/cccc-client-core`（关闭 `mobile` feature，零 UniFFI 开销），统一承载多 Host 配对（`pair_remote_host`）、macOS Keychain Ed25519 私钥存储、401 校时、SQLite 本地缓存、离线幂等动作队列（`submit_remote_action`）与 `mark_remote_read`；
  - 同时保留本机免配对回环 sidecar / 外部 daemon 的直连探测、SSE 唤醒与 WebView 导航体验，并按 `host_id` 自动去重聚合本机与远端 `needs-you` 快照。

## 在本机共用工作组

以上自动启动行为适用于当前源码构建。v0.5.1 的已发布安装包在找不到后台时仍会打开独立空间。

- 先开桌面应用后，在命令行运行 `cccc groups` 可以查看同一批工作组。新版 macOS CLI 直接运行 `cccc` 时，如果已确认同一目录的后台正在运行，会显示网页地址并退出。
- 关闭窗口或退出 4C 不会停止共用后台。要停止它，在使用同一数据目录的命令行执行 `cccc daemon stop`。后台升级或断线时，桌面应用等待原后台恢复并跟随新的端口。需要手动启动时可重新打开应用，或选择「重新连接后台」。
- 若 CLI 设置了自定义 `CCCC_HOME`，请确保桌面应用也使用该目录。从 Finder 或程序坞打开时，应用会读取登录 shell 配置里的 `PATH`，让后台找到 Codex、Claude 等命令行工具。其他终端环境变量不会读取。端口被其他实例占用时，应用不会把它当成当前工作区。可在「打开日志目录」中查看 `local.log`。
- 桌面启动时使用 CLI 的单实例锁。连接前通过现有 Web 就绪接口验证当前运行实例。独立空间仅供明确选用，自动模式不会在连接失败后打开空白的独立工作组列表。

## 在多台 CCCC 之间切换

展开侧栏，点击左上角的产品名称即可打开主机菜单，也可以聚焦名称后按回车或空格。未连接 Connect 时也能使用。侧栏收起时可从 Mac 顶栏的「主机」菜单切换。

1. 在 Mac 顶栏「主机」或 4C 菜单栏图标中选「添加主机…」。可以粘贴局域网地址、公网 HTTPS 地址、一次性网页登录链接、`cccc://pair` 链接或配对二维码里的 JSON。名称留空时沿用主机名。
2. 点击「添加」。同一地址再次添加会复用原来的主机，已打开的窗口也可以用新链接重新登录。设备配对与网页登录各自独立，远端如果要求登录，仍需使用该主机的网页登录方式。
3. 多主机时，顶栏与托盘菜单显示当前主机和待处理数。应用在前台时按 `⌘1` 返回本机，`⌘2` 到 `⌘9` 按菜单顺序切换。只有本机时不占用数字快捷键。全局 `⌘⇧C` 唤醒当前主机。
4. 打开「管理主机…」可点击主机切换、改名、移除，或选「新窗口」并排查看。移除会关闭该主机的所有窗口，在本机清理对应的会话及配对记录。需要撤销服务器授权时，请同时在对应 CCCC 的设备设置中撤销。选「退出 4C」可结束桌面应用，外部 daemon 继续运行。

窗口左侧会排着其他主机的缩略图、名称和待处理数，点一下就换到前面，当前主机缩回它的位置。左边放不下时缩略图收起，把鼠标移到屏幕左边缘会再滑出。全屏时直接切换，不播放动画。缩略图之间的空白不挡后面的窗口。指到的缩略图会朝鼠标倾斜，上下拖动可以调整顺序，重启后保留。指到缩略图，点右上角的按钮可以单独隐藏这台，在「管理主机」里恢复；「主机 → 左侧显示其他主机」控制全部。只有一台主机时不显示。缩略图是那台主机的真实页面，4C 会在后台提前打开其他主机，在最前面时约每 20 秒更新一次，切换时也不用等加载。画面只保存在内存中，不需要屏幕录制权限（`src/stage.rs`）。

切换使用同位置的独立窗口，不在聊天区添加标签栏。本机与最近打开的三台远端可同时保留页面和草稿。继续打开其他主机会回收最久未使用的远端窗口，重新进入时页面会重新加载。另开的独立窗口不计入这四台。macOS 14 及以上按主机隔离 WebKit 数据，同一主机的多个窗口共享登录。macOS 13 上远端窗口使用临时会话，重开可能需要重新登录。

本机始终排在首位。已配对主机需要有可用的网页地址，仅中继连接的主机不出现在切换菜单。优先核对局域网地址的主机编号，无法核对时回退到已配对的直连地址。已配对主机的待处理数来自 ClientCore，自定义主机读取保活页面的应用角标，不在桌面端复制网页登录凭据。

自定义主机地址和名称保存在 `~/Library/Application Support/ai.dweb.4c.mac/shell-config.json`。应用只保存协议、主机名和端口，一次性登录码不写入该配置。配对私钥仍由 macOS 钥匙串管理。只添加信任的主机，公网连接使用 HTTPS。

## 实时语音

在本机工作区或远程 HTTPS 工作区启动实时语音时，请允许当前站点和 4C 使用麦克风。曾拒绝系统请求时，可到「系统设置 → 隐私与安全性 → 麦克风」重新允许 4C。桌面壳不向网页开放摄像头。

打包时，Tauri 会将 `src-tauri/Info.plist` 中的麦克风用途说明合并到应用。缺少说明时，WKWebView 会隐藏 `navigator.mediaDevices`。正式包在提交公证前还会检查应用签名中的 `com.apple.security.device.audio-input`。

## 更新 Mac 应用

带更新签名配置的版本启动后检查一次，以后每 6 小时检查一次。新版会在后台下载并验签，然后在窗口右下角显示更新卡片。点「稍后」不再提醒这个版本。也可以从顶部 4C 菜单或托盘选择「更新至 4C …」。

在「自动」模式下，4C 会核对本机后台的身份、更新来源和目标版本。随应用启动的共用后台，或支持原位升级到同一版本的正式版后台，通过保留智能体的预检后，卡片会显示「一起更新」。点一次即可先安装应用，再复查并更新后台。页面会短暂断开，打开的终端可能关闭。4C 重新打开后会报告结果。若后台换了实例、目标发生变化或无法保留智能体，4C 会停止这一步，提示你核对后台。

「更新 4C」只安装应用。自行编译的后台、手动指定的连接地址和远端主机不参与「一起更新」。在本机窗口的「全部设置 → 更新」中可以分别查看 4C 应用和当前后台的版本。重启后台会使用本机已有的程序，重启前可查看目标版本。

在卡片上点「不再提醒」，或在 **4C → 自动检查更新** 取消勾选，会停止自动检查、下载和提醒，网页里的更新卡片也不再出现。托盘的「通知与菜单栏」有同一个开关。关闭后仍可从「检查更新…」手动更新，待办提醒不受影响。

独立运行的 CCCC 后台也在这里更新。后台程序换成新构建，或有可原位安装的发布版时，右下角会显示卡片，菜单显示「更新 CCCC 至 …」。同意后后台重启，智能体继续工作。不能保留智能体时不会更新。请求由本机窗口里已登录的页面发出，4C 不保存登录凭据。后台离线期间 4C 只等它恢复，不会改用内置服务。

更新卡片是 4C 自己的小窗口（`src/updater/card.rs`），网页不能触发上面的按钮。透明圆角需要 `macOSPrivateApi`，因此这个应用只走 DMG 分发，不能上架 Mac App Store。

旧版独立空间有智能体在工作时，可选「空闲后更新」，等待期间可从菜单取消。无法确认状态时不会停止内置服务。4C 会尝试回到原主机和工作组，登录过期的主机仍需重新登录。

## 本地开发与校验

```bash
# 仅检查与编译 Rust 桌面壳（无需修改根 Cargo.toml）
cd apps/mac-tauri/src-tauri
cargo fmt --check
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
cargo build

# 开发热连（先在仓库 web/ 启动 npm run dev，端口 5555）
cargo tauri dev
```

常用调试环境变量：

| 变量 | 说明 |
| --- | --- |
| `CCCC_HOME` | 与命令行共用的数据目录，默认 `~/.cccc` |
| `CCCC_TAURI_MODE` | `auto` / `external` / `managed_sidecar` |
| `CCCC_DESKTOP_URL` | 自定义外部 daemon 地址（如 `http://127.0.0.1:8848`） |
| `CCCC_TAURI_HOME` | 覆盖内置 sidecar 隔离数据目录 |
| `CCCC_TAURI_CONFIG` | 指定桌面壳配置文件，便于独立验证主机列表 |
| `CCCC_TAURI_CLIENT_DB` | 指定独立的 ClientCore SQLite 缓存 |
| `CCCC_TAURI_PORT` | 指定内置 sidecar 首选端口（冲突时自动顺延） |
| `CCCC_BIN` | 指定 `cccc` 可执行文件路径 |
| `CCCC_TAURI_SHORTCUT` | 覆盖全局唤醒快捷键（默认 `CommandOrControl+Shift+C`） |

## 打包和公证

在 Apple 芯片 Mac 上从仓库根目录运行。需要 Xcode、Rust 1.94、Tauri CLI 2.12.6 和前端依赖。

- **本机试用**运行 `./apps/mac-tauri/scripts/build-dmg.sh`。默认使用临时签名，不向 Apple 提交。可用 `SIDECAR_BIN` 指定内置的 `cccc`。
- **官网分发**先按[Apple 发布清单](../../docs/guide/apple-release-checklist.md)配置 Developer ID Application 签名和公证凭据，再执行以下步骤。

```bash
./apps/mac-tauri/scripts/build-dmg.sh --check
node scripts/prepare_rust_web_assets.mjs
cargo build --release --locked --features standalone -p cccc --bin cccc
SIDECAR_BIN="$PWD/target/release/cccc" SKIP_WEB_BUILD=1 \
  ./apps/mac-tauri/scripts/build-dmg.sh --release
```

`--release` 会向 Apple 提交签名后的 DMG。公证、票据装订、Gatekeeper 和包内版本检查全部通过后，才会在 `src-tauri/target/release/bundle/dmg/` 生成对应的 `.dmg.sha256`。只分发此时生成的安装包和校验文件。命令本身不发布到 GitHub。

更新包另用 minisign 签名。按[发布清单](../../docs/guide/apple-release-checklist.md)在构建前配置更新公钥，公证后运行 `scripts/package-update.sh`。旧版没有更新公钥，需要先用 DMG 安装一次新版。
