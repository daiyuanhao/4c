#!/usr/bin/env bash
# 从已通过公证及装订检查的最终 DMG 生成更新包。只在签名进程中使用更新私钥。
set -euo pipefail
set +x
umask 077
fail() { echo "4C: $*" >&2; exit 1; }
[[ $# == 1 && -s "$1" && ! -L "$1" ]] || fail "请指定本次公证通过的 DMG。"
: "${TAURI_UPDATER_PUBKEY:?缺少更新公钥}"
key="${TAURI_SIGNING_PRIVATE_KEY:-}"
key_path="${TAURI_SIGNING_PRIVATE_KEY_PATH:-}"
password="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PATH TAURI_SIGNING_PRIVATE_KEY_PASSWORD
[[ -n "$key" || -s "$key_path" ]] || fail "未配置更新签名。"
script_dir="$(cd "$(dirname "$0")" && pwd)"
dir="$(cd "$(dirname "$1")" && pwd)"
dmg="$dir/$(basename "$1")"
cd "$script_dir/../src-tauri"
version="$(plutil -extract version raw -o - tauri.conf.json)"
base="4C_${version}_aarch64"
[[ "$(basename "$dmg")" == "$base.dmg" ]] || fail "版本与 DMG 文件名不匹配。"
(cd "$dir" && shasum -a 256 -c "$base.dmg.sha256")
xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature "$dmg"

work="$(mktemp -d "$dir/.4c-update.XXXXXXXX")"
mount="$work/mount"
cleanup() {
  if [[ "$mounted" == yes ]]; then hdiutil detach "$mount" >/dev/null || return 1; fi
  rm -rf -- "${work:?}"
}
mounted=no
trap cleanup EXIT
mkdir "$mount"
hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$dmg" >/dev/null
mounted=yes
[[ -d "$mount/4C.app" && ! -L "$mount/4C.app" ]] || fail "安装包中缺少 4C.app。"
ditto "$mount/4C.app" "$work/4C.app"
hdiutil detach "$mount" >/dev/null
mounted=no
app="$work/4C.app"
[[ "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" == ai.dweb.4c.mac &&
   "$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" == "$version" ]] ||
  fail "更新包标识或版本错误。"
xcrun stapler staple "$app"
archive="$base.app.tar.gz"
COPYFILE_DISABLE=1 tar -czf "$work/$archive" -C "$work" 4C.app
# 对解压副本再次验收，避免归档丢失票据或执行权限。
mkdir "$work/verify"
tar -xzf "$work/$archive" -C "$work/verify"
app="$work/verify/4C.app"
xcrun stapler validate "$app"
codesign --verify --deep --strict "$app"
spctl --assess --type execute "$app"
[[ -x "$app/Contents/MacOS/cccc" && -x "$app/Contents/MacOS/cccc-mac-tauri" ]] || fail "程序文件不完整。"

(
  if [[ -n "$key" ]]; then export TAURI_SIGNING_PRIVATE_KEY="$key"
  else export TAURI_SIGNING_PRIVATE_KEY_PATH="$key_path"; fi
  export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$password"
  cargo tauri signer sign --app-version "$version" "$work/$archive" >/dev/null 2>&1
) || fail "更新签名失败，请检查 Tauri CLI 版本和签名配置。"
unset key key_path password
cargo run --quiet --locked --release --example update_manifest -- "$work" > "$work/latest.json"
[[ -s "$work/latest.json" ]] || fail "缺少更新清单。"
mv "$work/$archive" "$work/$archive.sig" "$work/latest.json" "$dir/"
echo "4C $version 更新包、版本签名和清单已验证。"
