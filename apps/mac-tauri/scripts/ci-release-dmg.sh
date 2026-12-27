#!/usr/bin/env bash
# 仅供 GitHub 托管的临时 macOS 构建机使用。本机直接使用 build-dmg.sh --release。
set -euo pipefail
set +x
umask 077
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] ||
  { echo "需要 GitHub 托管的临时构建机。" >&2; exit 1; }
: "${APPLE_CERTIFICATE_BASE64:?缺少 Developer ID Application 证书}"
: "${APPLE_CERTIFICATE_PASSWORD:?缺少证书导入密码}"

work="$(mktemp -d "${RUNNER_TEMP:?}/4c-signing.XXXXXXXX")"
keychain="$work/signing.keychain-db"
cleanup() {
  if [[ -e "$keychain" ]]; then
    security delete-keychain "$keychain" >/dev/null
  fi
  rm -f "$work/signing.p12" "$work/notary.p8"
  rmdir "$work"
}
trap cleanup EXIT

# create-keychain 默认加入用户搜索列表，删除时自动移除，不替换登录钥匙串。
password="$(openssl rand -hex 32)"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 5400 "$keychain"
security unlock-keychain -p "$password" "$keychain"
printf '%s' "$APPLE_CERTIFICATE_BASE64" | base64 --decode > "$work/signing.p12"
security import "$work/signing.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" \
  -f pkcs12 -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
rm -f "$work/signing.p12"
unset password APPLE_CERTIFICATE_BASE64 APPLE_CERTIFICATE_PASSWORD

if [[ -n "${APPLE_API_KEY_BASE64:-}" ]]; then
  printf '%s' "$APPLE_API_KEY_BASE64" | base64 --decode > "$work/notary.p8"
  export APPLE_API_KEY_PATH="$work/notary.p8"
  unset APPLE_API_KEY_BASE64
fi
"$(dirname "$0")/build-dmg.sh" --release
