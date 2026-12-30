#!/usr/bin/env bash
# 公证正式分发的 4C 磁盘映像。只在装订和所有验收通过后生成校验文件。
set -euo pipefail
set +x
umask 077
export LC_ALL=C

fail() { echo "4C: $*" >&2; exit 1; }

# 本机优先用钥匙串。兼容已有 NOTARY_* 和 Tauri 的 APPLE_* 配置。
notary_auth() {
  local key_path="${NOTARY_KEY_PATH:-${APPLE_API_KEY_PATH:-}}"
  local key_id="${NOTARY_KEY_ID:-${APPLE_API_KEY:-}}"
  local issuer="${NOTARY_ISSUER_ID:-${APPLE_API_ISSUER:-}}"
  if [[ -n "${NOTARY_KEYCHAIN_PROFILE:-}" ]]; then
    auth=(--keychain-profile "$NOTARY_KEYCHAIN_PROFILE")
  elif [[ -n "$key_path" && -s "$key_path" && -n "$key_id" && -n "$issuer" ]]; then
    auth=(--key "$key_path" --key-id "$key_id" --issuer "$issuer")
  elif [[ -n "${APPLE_ID:-}" && -n "${APPLE_TEAM_ID:-}" && -n "${APPLE_PASSWORD:-}" ]]; then
    auth=(--apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_PASSWORD")
  else
    fail "缺少公证凭据。请配置 NOTARY_KEYCHAIN_PROFILE 或完整的 Apple 公证凭据。"
  fi
  xcrun --find notarytool >/dev/null
  xcrun --find stapler >/dev/null
}

if [[ "${1:-}" == --check ]]; then
  notary_auth
  exit 0
fi
[[ $# == 1 && "$1" == *.dmg && -s "$1" && ! -L "$1" ]] || fail "用法: $0 <4C.dmg>"
cd "$(dirname "$1")"
name="$(basename "$1")"
# codesign 把数字开头的裸文件名当成进程 ID。保留路径前缀，校验文件中仍使用原名。
dmg="./$name"
[[ "$name" == 4C_*_aarch64.dmg ]] || fail "请指定 4C 的 Apple Silicon 安装包。"
version="${name#4C_}"
version="${version%_aarch64.dmg}"
notary_auth
rm -f "$dmg.sha256"

# 只接受 Apple 签发的 Developer ID Application，临时签名也可能通过普通 --verify。
verify_signature() {
  local info team
  codesign --verify --strict -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$1" ||
    fail "签名校验失败，需要 Developer ID Application 签名。"
  info="$(codesign --display --verbose=4 "$1" 2>&1)"
  team="$(sed -n 's/^TeamIdentifier=//p' <<<"$info")"
  [[ "$info" == *"Authority=Developer ID Application:"* && "$info" == *"Timestamp="* &&
     -n "$team" && "$team" != 'not set' ]] || fail "签名缺少 Developer ID 或安全时间戳。"
  if [[ "$1" == "$dmg" ]]; then
    signing_team="$team"
  else
    [[ "$team" == "$signing_team" && "$info" == *"(runtime)"* ]] ||
      fail "应用与安装包签名团队不一致，或未开启 Hardened Runtime。"
  fi
}

verify_contents() (
  local volume app plist sidecar usage
  volume="$(mktemp -d "${TMPDIR:-/tmp}/4c-check.XXXXXXXX")"
  trap 'rmdir "$volume"' EXIT
  hdiutil attach -nobrowse -readonly -mountpoint "$volume" "$dmg" >/dev/null
  trap 'hdiutil detach "$volume" >/dev/null && { [[ ! -d "$volume" ]] || rmdir "$volume"; }' EXIT
  app="$volume/4C.app"
  plist="$app/Contents/Info.plist"
  sidecar="$app/Contents/MacOS/cccc"
  [[ -d "$app" && ! -L "$app" && -x "$sidecar" && ! -L "$sidecar" ]] ||
    fail "映像内缺少 4C.app 或内置 cccc。"
  codesign --verify --deep --strict "$app"
  verify_signature "$app"
  verify_signature "$sidecar"
  # 检查打包后的应用。缺少用途说明时，WKWebView 会隐藏整个 mediaDevices 接口。
  usage="$(plutil -extract NSMicrophoneUsageDescription raw -expect string -o - "$plist")" &&
    [[ "$usage" =~ [^[:space:]] ]] || fail "应用缺少麦克风用途说明。"
  [[ "$(codesign --display --entitlements - --xml "$app" 2>/dev/null |
    plutil -extract 'com\.apple\.security\.device\.audio-input' raw -expect bool -o - -)" == true ]] ||
    fail "应用签名缺少麦克风音频输入权限。"
  lipo -verify_arch arm64 "$app/Contents/MacOS/cccc-mac-tauri"
  lipo -verify_arch arm64 "$sidecar"
  [[ "$(plutil -extract CFBundleIdentifier raw -o - "$plist")" == ai.dweb.4c.mac &&
     "$(plutil -extract CFBundleShortVersionString raw -o - "$plist")" == "$version" ]] ||
    fail "应用标识或版本与安装包不一致。"
  if [[ "$1" == verified ]]; then
    spctl --assess --type execute "$app"
    [[ "$("$sidecar" --version)" == "cccc $version" ]] || fail "内置 cccc 版本不匹配。"
  fi
)

hdiutil verify "$dmg" >/dev/null
verify_signature "$dmg"
verify_contents signed

echo ">>> 正在向 Apple 提交最终 DMG 并等待公证结果…"
result="$(xcrun notarytool submit "$dmg" "${auth[@]}" --wait --timeout 25m --output-format json)" ||
  fail "Apple 公证提交或等待失败。请在 notarytool history 中核实状态。"
status="$(plutil -extract status raw -o - - <<<"$result")" || fail "无法读取 Apple 公证结果。"
[[ "$status" == Accepted ]] || fail "Apple 未接受此次公证。请使用 notarytool log 查看原因。"

xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
hdiutil verify "$dmg" >/dev/null
verify_signature "$dmg"
spctl --assess --type open --context context:primary-signature "$dmg"
verify_contents verified
shasum -a 256 "$name" > "$dmg.sha256"
shasum -a 256 -c "$dmg.sha256"
