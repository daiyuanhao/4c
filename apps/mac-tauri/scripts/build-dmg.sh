#!/usr/bin/env bash
# 默认只构建本机测试包。--check 检查正式分发配置，--release 另外执行公证和验收。
set -euo pipefail
set +x
unset RUSTUP_TOOLCHAIN CARGO RUSTUP_TOOLCHAIN_SOURCE CARGO_PKG_RUST_VERSION

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$APP_DIR/../.." && pwd)"
WEB_DIR="$REPO_ROOT/web"
TAURI_DIR="$APP_DIR/src-tauri"
mode="${1:-local}"

fail() { echo "4C: $*" >&2; exit 1; }

# 只选择带私钥的有效 Developer ID Application。多张时不能猜测签名团队。
select_identity() {
  local identity
  identity="$(security find-identity -v -p codesigning | awk -F '"' '
    $2 ~ /^Developer ID Application: / {
      split($1, fields, " ")
      want = ENVIRON["APPLE_SIGNING_IDENTITY"]
      if (!want || want == $2 || toupper(want) == fields[2]) print fields[2]
    }')"
  [[ -n "$identity" ]] || fail "没有匹配的 Developer ID Application 证书和私钥。"
  [[ "$identity" =~ ^[0-9A-Fa-f]{40}$ ]] ||
    fail "请用 APPLE_SIGNING_IDENTITY 指定唯一的 Developer ID Application。"
  export APPLE_SIGNING_IDENTITY="$identity"
}

[[ $# -le 1 ]] || fail "用法: $0 [--check|--release]"
case "$mode" in
  --release|--check)
    [[ "$(uname -m)" == arm64 ]] || fail "正式包需要 Apple Silicon 构建机。"
    select_identity
    "$SCRIPT_DIR/notarize-dmg.sh" --check
    if [[ "$mode" == --check ]]; then
      echo "签名身份、公证参数和工具就绪。未访问 Apple 公证服务。"
      exit 0
    fi
    [[ -n "${SIDECAR_BIN:-}" && -x "$SIDECAR_BIN" ]] || fail "正式包需要用 SIDECAR_BIN 指定内置 cccc。"
    version="$(sed -n 's/^version = "\([^"]*\)"/\1/p' "$REPO_ROOT/Cargo.toml" | head -1)"
    [[ -n "$version" && "$(plutil -extract version raw -o - "$TAURI_DIR/tauri.conf.json")" == "$version" &&
       "$("$SIDECAR_BIN" --version)" == "cccc $version" ]] || fail "桌面应用、内置 cccc 和工作区版本必须一致。"
    ;;
  local)
    export APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:--}"
    echo ">>> 本机测试模式，不公证、不发布。"
    ;;
  *) fail "用法: $0 [--check|--release]" ;;
esac

# 只向 Apple 提交最终 DMG 一次，避免 Tauri 另行提交中间 .app。
build_bundles() (
  # 更新签名只用于公证后的最终副本，编译、Web 构建与 Apple 签名无需接触它。
  unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PATH TAURI_SIGNING_PRIVATE_KEY_PASSWORD
  unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH
  unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_CERTIFICATE_BASE64 APPLE_API_KEY_BASE64
  unset NOTARY_KEYCHAIN_PROFILE NOTARY_KEY_PATH NOTARY_KEY_ID NOTARY_ISSUER_ID
  if [[ "${SKIP_WEB_BUILD:-0}" != 1 && ( "$mode" == --release || ! -d "$WEB_DIR/dist" ) ]]; then
    (cd "$WEB_DIR" && npm run build)
  fi
  [[ -s "$WEB_DIR/dist/index.html" ]] || fail "缺少 web/dist/index.html，请先构建前端。"

  local args=(--bundles app,dmg)
  if [[ -n "${SIDECAR_BIN:-}" ]]; then
    "$SCRIPT_DIR/stage-sidecar.sh" "$SIDECAR_BIN"
    args+=(--config '{"bundle":{"externalBin":["binaries/cccc"]}}')
  fi
  if [[ -n "${TAURI_UPDATER_PUBKEY:-}" ]]; then
    args+=(--config "{\"plugins\":{\"updater\":{\"pubkey\":\"${TAURI_UPDATER_PUBKEY//\"/\\\"}\"}}}")
  fi
  cd "$TAURI_DIR"
  # Tauri 依次签署 externalBin、主程序、.app 和 DMG。可执行文件使用 Hardened Runtime。
  cargo tauri build "${args[@]}"
)

target_dir="${CARGO_TARGET_DIR:-target}"
[[ "$target_dir" == /* ]] || target_dir="$TAURI_DIR/$target_dir"
bundle_dir="$target_dir/release/bundle"
if [[ "$mode" == --release ]]; then
  dmg="$bundle_dir/dmg/4C_${version}_aarch64.dmg"
  # Tauri 会重建指定版本的 DMG，不能把上次留下的包当成新产物。
  rm -f "$dmg" "$dmg.sha256"
fi
# 用 LZMA 重新压缩，下载体积约减少四分之一。转换会丢掉映像签名，需要重新签一次。
shrink_dmg() {
  local small="${1%.dmg}.small.dmg" stamp=--timestamp=none
  [[ "$APPLE_SIGNING_IDENTITY" == - ]] || stamp=--timestamp
  rm -f "$small"
  hdiutil convert "$1" -format ULMO -o "$small" >/dev/null
  codesign --force --sign "$APPLE_SIGNING_IDENTITY" "$stamp" "$small"
  mv "$small" "$1"
}

build_bundles
built="$bundle_dir/dmg/4C_$(plutil -extract version raw -o - "$TAURI_DIR/tauri.conf.json")_aarch64.dmg"
[[ ! -s "$built" ]] || shrink_dmg "$built"
if [[ "$mode" == --release ]]; then
  [[ -s "$dmg" && ! -L "$dmg" ]] || fail "未找到本轮 DMG。"
  "$SCRIPT_DIR/notarize-dmg.sh" "$dmg"
fi
echo ">>> 构建完成，产物位于 $bundle_dir"
