# Apple 双端发布清单（Mac 桌面端 & iOS TestFlight）

本清单覆盖 **4C macOS 桌面端（`.dmg` + 自动更新）** 与 **4C iOS 伴侣端（TestFlight / App Store）** 的正式签名发布步骤。

> **安全红线**：任何 Apple Team ID、`.p12` 证书、App 专用密码、APNs `.p8` 私钥、Tauri updater 私钥都**严禁写入代码仓库、文档或聊天记录**，仅保存在本机隔离目录 / 钥匙串或 GitHub Repository Secrets。

---

## 一、官网 Mac 桌面版

### 准备签名和公证

官网分发需要 **Developer ID Application** 证书和对应私钥。Apple Development、Apple Distribution 和 Developer ID Installer 都不能替代它。团队账号持有人可以在 Xcode 的 **Settings → Apple Accounts → 团队 → Manage Certificates → ＋** 中创建。

签名机和账号持有人不在一起时，在签名机上用 Apple 证书助理[生成签名请求](https://developer.apple.com/help/account/certificates/create-a-certificate-signing-request/)，选择保存到磁盘。只将 `.certSigningRequest` 交给[账号持有人签发](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)。在原 Mac 上导入返回的 `.cer`。私钥始终留在签名机的钥匙串。

本机推荐通过 `xcrun notarytool store-credentials` 交互保存公证凭据，再将配置名指定给 `NOTARY_KEYCHAIN_PROFILE`。只有一张可用签名证书时会自动选中。多张时，设置 `APPLE_SIGNING_IDENTITY` 为证书全名或其指纹，避免选错团队。

### 本机正式构建

在 Apple 芯片 Mac 上使用完整 Xcode、Rust 工具链、Tauri CLI 2.12.6 和已安装依赖的 Web 项目。从仓库根目录运行。先检查配置，确认通过后再构建。

```bash
export NOTARY_KEYCHAIN_PROFILE=4c-notary
./apps/mac-tauri/scripts/build-dmg.sh --check
```

`--check` 检查钥匙串中可用的签名身份、工具和公证参数，不联网验证账号。下面的 `--release` 会把有签名的最终 DMG 上传给 Apple 公证，操作前要确认构建内容可以提交。

```bash
node scripts/prepare_rust_web_assets.mjs
cargo build --release --locked --features standalone -p cccc --bin cccc
SIDECAR_BIN="$PWD/target/release/cccc" SKIP_WEB_BUILD=1 \
  ./apps/mac-tauri/scripts/build-dmg.sh --release
```

Tauri 依次签署内置 `cccc`、主程序、应用包和磁盘映像。脚本只读挂载映像，检查签名链、团队、时间戳、Hardened Runtime、应用标识和架构。它只向 Apple 提交最终 DMG 一次。收到 `Accepted` 后装订并验证票据，再用 Gatekeeper 检查 DMG 和包内的 `4C.app`，核对内置程序版本。最后生成 SHA-256 校验文件。

- 只分发 `apps/mac-tauri/src-tauri/target/release/bundle/dmg/` 下同一次成功构建的 `.dmg` 和 `.dmg.sha256`。装订会改变文件，装订前的校验值无效。正式发布前在另一台 Mac 上从浏览器下载试装，保留系统默认安全策略。
- 公证超时或被拒时，用 `xcrun notarytool history` 和 `xcrun notarytool log` 核对提交状态。对完成签名的 4C 映像，可以用 `./apps/mac-tauri/scripts/notarize-dmg.sh <文件路径>` 重新提交。先确认上次请求已经结束。
- 不带参数的 `build-dmg.sh` 用于本机测试，不发送公证请求。现有的临时签名包需要重新构建，无法靠附加校验文件取得公证。

### Mac 应用内更新

1. 构建 DMG 前，向构建进程提供固定的 `TAURI_UPDATER_PUBKEY`。这是独立于 Apple Developer ID 的更新验签公钥。旧客户端缺少该公钥，需要先手动安装一次带公钥的 DMG。
2. DMG 公证成功后，从隔离的凭据存储向签名进程提供 `TAURI_SIGNING_PRIVATE_KEY_PATH` 或 `TAURI_SIGNING_PRIVATE_KEY` 和对应的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。保留同一公钥。使用支持 [版本签名](https://v2.tauri.app/release/tauri-cli/) 的 Tauri CLI。
3. 运行 `./apps/mac-tauri/scripts/package-update.sh <已装订的DMG路径>`。脚本从只读 DMG 复制应用，装订副本后打包，再对解压副本检查票据、代码签名和 Gatekeeper。最后核对更新签名、版本和公钥。任一步失败均停止分发。
4. 将同目录下的 `4C_<版本>_aarch64.app.tar.gz` 和对应的 `.sig` 上传到同一版本的 GitHub Release，最后上传 `latest.json`。清单的 `darwin-aarch64` 地址指向该版本的归档。验证上一版能提示、稍后、取消等待、完成安装并回到原工作组。关闭更新通知后，手动检查仍须可用。

### GitHub Actions

推送版本标签时，如果仓库没有配置 Apple 签名证书和证书密码，`Release Apple Apps (Mac & iOS)` 会提示由本机负责签名，并继续验证 iOS。此时工作流成功只说明验证完成。发布人需在签名 Mac 上核对标签对应的源码，完成上面的签名、公证和验收，等主工作流创建 GitHub Release 后再上传已验收的文件，并核对公开下载的摘要。

只要配过证书或证书密码中的任一项，标签构建就走 CI 签名，配置不完整会失败。手动指定 `release_tag` 也需要完整凭据和一致的源码。手动运行且不填标签时仅生成测试包，不上传到 GitHub Release。

未配置更新密钥时，CI 仅分发公证后的 DMG 和校验文件。只提供一侧密钥或公私钥不匹配会停止发布。更新私钥仅供生成更新包的步骤使用。

优先保留本机签名。只有已获授权的独立构建环境才可使用下列 CI 配置。不要导出本机私钥给他人，也不要把密钥写入仓库、命令历史或日志。

- 签名使用已有的 `APPLE_CERTIFICATE_BASE64` 和 `APPLE_CERTIFICATE_PASSWORD`。工作流在 GitHub 托管的 macOS 构建机创建临时钥匙串，在退出时清理。
- 公证可用团队 API 密钥配置 `APPLE_API_KEY`、`APPLE_API_ISSUER` 和 `APPLE_API_KEY_BASE64`。构建机会在临时目录写入密钥并在退出时清理。也可使用 `APPLE_ID`、`APPLE_PASSWORD`（App 专用密码）、`APPLE_TEAM_ID`。
- 本机已有的 API 密钥文件可通过 `NOTARY_KEY_PATH`、`NOTARY_KEY_ID`、`NOTARY_ISSUER_ID` 使用，也支持 `APPLE_API_KEY_PATH` 配合上述团队密钥 ID 和签发者 ID。

---

## 二、iOS 伴侣端（TestFlight）

### 1. Apple Developer 后台一次性准备（3 分钟）

1. 注册 1 个 **App Group**（例如 `group.com.yourorg.cccc.companion`）；
2. 注册 3 个 **App ID** 并统一勾选 **App Groups** + **Keychain Sharing**，其中主 App 额外勾选 **Push Notifications**：
   - 主 App：`<YOUR_PREFIX>`（例如 `com.yourorg.cccc.companion`）
   - 通知服务扩展：`<YOUR_PREFIX>.notification-service`
   - 桌面小组件/灵动岛：`<YOUR_PREFIX>.widgets`
3. 在 App Store Connect 新建对应主 App Bundle ID 的 App 记录；
4. 如需锁屏实时推送，在 Apple Developer → **Keys** 新建 1 把启用 **Apple Push Notifications service (APNs)** 的 `.p8` 密钥，妥善下载到本机隔离目录（权限 `0600`）。

### 2. 本机创建私有签名配置（已被 `.gitignore` 排除）

```bash
cat > apps/ios/Config/Signing.local.xcconfig <<'EOF'
DEVELOPMENT_TEAM = YOUR10CHARID
CCCC_BUNDLE_ID_PREFIX = com.yourorg.cccc.companion
CCCC_APP_GROUP_ID = group.com.yourorg.cccc.companion
CCCC_KEYCHAIN_GROUP_SUFFIX = com.yourorg.cccc.companion.shared
CCCC_APS_ENVIRONMENT = production
EOF
```

### 3. 一键构建并上传 TestFlight

```bash
./apps/ios/scripts/archive-testflight.sh
```

脚本会自动重编最新 release 双架构 `CcccClientCoreFFI.xcframework`、跑完 `swift test` 并生成 `apps/ios/build/CCCCCompanion.xcarchive`。随后执行：

```bash
open apps/ios/build/CCCCCompanion.xcarchive
```

在 Xcode Organizer 中点击 **Distribute App → TestFlight & App Store** 即可上传内测。

---

## 三、主机端开启真实 APNs 锁屏推送（可选）

在您的主力电脑本机创建 `~/.cccc/apns_config.yaml`（权限 `0600`，严禁入库）：

```yaml
key_id: "YOUR_APNS_KEY_ID"
team_id: "YOUR_TEAM_ID"
bundle_id: "com.yourorg.cccc.companion"
private_key_path: "/Users/yourname/.cccc/AuthKey_YOURKEYID.p8"
sandbox: false # TestFlight / App Store 用 false；Xcode Debug 真机直装用 true
```

保存后在 4C 网页端调用 `GET /api/v1/push/status` 确认 `apns_configured: true` 即生效。
