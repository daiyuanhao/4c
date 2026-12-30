"""Exercise the actual release scripts without a keychain, an Apple account or a network."""

from __future__ import annotations

import hashlib
import json
import os
import plistlib
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
BUILD = Path("apps/mac-tauri/scripts/build-dmg.sh")
DMG = Path("apps/mac-tauri/src-tauri/target/release/bundle/dmg/4C_1.2.3_aarch64.dmg")
pytestmark = pytest.mark.skipif(os.name == "nt", reason="macOS scripts use POSIX paths")


# Run tools only from the fixture directory. No call may reach a real signing service.
TOOL = r"""#!/bin/bash
set -eu
cmd=${0##*/}
printf '%s %s\n' "$cmd" "${1:-}" >> "$LOG"
case "$cmd" in
  uname) echo arm64 ;;
  rustc) echo 'host: aarch64-apple-darwin' ;;
  security)
    if [[ "$1" == find-identity ]]; then
      echo '1) AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA "Apple Development: Test"'
      if [[ "$SCENARIO" != missing ]]; then
        echo '2) BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB "Developer ID Application: Example"'
      fi
      if [[ "$SCENARIO" == ambiguous ]]; then
        echo '3) CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC "Developer ID Application: Other"'
      fi
    fi ;;
  cargo)
    [[ "${NOTARY_KEYCHAIN_PROFILE:-}${APPLE_ID:-}${APPLE_API_KEY_PATH:-}" == "" ]]
    if [[ "$SCENARIO" == local ]]; then
      [[ "$APPLE_SIGNING_IDENTITY" == - ]]
    else
      [[ "$APPLE_SIGNING_IDENTITY" == BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB ]]
    fi
    [[ "$*" == *externalBin* && -x binaries/cccc-aarch64-apple-darwin ]]
    mkdir -p "${DMG%/*}"
    printf unsigned > "$DMG" ;;
  codesign)
    # A bare argument beginning with a digit is a process identifier to codesign.
    [[ "${!#}" != [0-9]* ]]
    case "$1" in
      --display)
        if [[ "$2" == --entitlements ]]; then
          [[ "${!#}" == */4C.app ]]
          echo "signed-app-entitlements"
          exit 0
        fi
        team=EXAMPLE
        if [[ "$SCENARIO" == other_team && "$*" == */MacOS/cccc ]]; then team=OTHER; fi
        echo "TeamIdentifier=$team"
        echo "Authority=Developer ID Application: Example"
        if [[ "$SCENARIO" != no_timestamp ]]; then echo 'Timestamp=Example'; fi
        if [[ "$SCENARIO" != no_runtime ]]; then echo 'flags=0x10000(runtime)'; fi ;;
      --verify)
        [[ "$SCENARIO" != adhoc ]] ;;
    esac ;;
  hdiutil)
    case "$1" in
      convert)
        [[ "$3 $4 $5" == "-format ULMO -o" ]]
        cp "$2" "$6" ;;
      attach)
        [[ "$2 $3 $4" == "-nobrowse -readonly -mountpoint" ]]
        mac="$5/4C.app/Contents/MacOS"
        mkdir -p "$mac"
        if [[ "$SCENARIO" != no_sidecar ]]; then cp "$SIDECAR_BIN" "$mac/cccc"; fi ;;
      detach)
        [[ "$2" == "$TMPDIR"/4c-check.* ]]
        rm -f "$2/4C.app/Contents/MacOS/cccc"
        rmdir "$2/4C.app/Contents/MacOS" "$2/4C.app/Contents" "$2/4C.app" ;;
    esac ;;
  plutil)
    case "$2" in
      NSMicrophoneUsageDescription)
        [[ "$SCENARIO" != missing_usage ]] || exit 1
        if [[ "$SCENARIO" == blank_usage ]]; then echo "  "; else echo "Voice chat"; fi ;;
      'com\.apple\.security\.device\.audio-input')
        [[ "$(cat)" == signed-app-entitlements ]]
        if [[ "$SCENARIO" == no_audio_input ]]; then echo false; else echo true; fi ;;
      CFBundleIdentifier) echo ai.dweb.4c.mac ;;
      status) if [[ "$(cat)" == '{"status":"Accepted"}' ]]; then echo Accepted; else echo Invalid; fi ;;
      *) echo 1.2.3 ;;
    esac ;;
  xcrun)
    case "$1" in
      --find) exit 0 ;;
      notarytool)
        [[ "$2" == submit && "$*" == *--wait* && "$*" == *'--output-format json'* ]]
        [[ "$SCENARIO" != submit_error ]] || exit 2
        if [[ "$SCENARIO" == rejected ]]; then echo '{"status":"Invalid"}'; else echo '{"status":"Accepted"}'; fi ;;
      stapler)
        [[ "$SCENARIO" != "fail_$2" ]] || exit 2
        if [[ "$2" == staple ]]; then printf '+ticket' >> "$3"; fi ;;
    esac ;;
  spctl) [[ "$SCENARIO" != "deny_$3" ]] ;;
  lipo) [[ "$SCENARIO" != wrong_arch ]] ;;
  shasum)
    [[ "$1" == -a && "$2" == 256 ]]
    if [[ "$3" == -c ]]; then
      [[ "$(cat "$4")" == "$EXPECTED  ${DMG##*/}" ]]
    else
      [[ "$(cat "$3")" == unsigned+ticket ]]
      printf '%s  %s\n' "$EXPECTED" "$3"
    fi ;;
esac
"""


@pytest.fixture
def build(tmp_path: Path):
    scripts = tmp_path / BUILD.parent
    shutil.copytree(ROOT / BUILD.parent, scripts)
    (tmp_path / "Cargo.toml").write_text('version = "1.2.3"\n')
    web = tmp_path / "web/dist"
    web.mkdir(parents=True)
    (web / "index.html").write_text("fixture")
    (tmp_path / "apps/mac-tauri/src-tauri").mkdir()
    tools = tmp_path / "tools"
    tools.mkdir()
    for cmd in "uname rustc security cargo codesign hdiutil plutil xcrun spctl lipo shasum".split():
        (tools / cmd).write_text(TOOL)
        (tools / cmd).chmod(0o755)
    binary = tmp_path / "cccc"
    binary.write_text("#!/bin/bash\necho 'cccc 1.2.3'\n")
    binary.chmod(0o755)
    digest = hashlib.sha256(b"unsigned+ticket").hexdigest()

    def run(scenario="success"):
        env = {
            "PATH": f"{tools}:/usr/bin:/bin",
            "TMPDIR": str(tmp_path),
            "SIDECAR_BIN": str(binary),
            "SKIP_WEB_BUILD": "1",
            "NOTARY_KEYCHAIN_PROFILE": "" if scenario == "no_auth" else "test-profile",
            "SCENARIO": scenario,
            "DMG": str(tmp_path / DMG),
            "LOG": str(tmp_path / "log"),
            "EXPECTED": digest,
        }
        args = [] if scenario == "local" else ["--release"]
        result = subprocess.run(
            ["bash", BUILD, *args],
            cwd=tmp_path,
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        )
        assert not list(tmp_path.glob("4c-check.*"))
        return result, (tmp_path / "log").read_text(), tmp_path / DMG

    return run


def test_voice_capture_has_mic_permission_without_camera():
    app = ROOT / "apps/mac-tauri/src-tauri"
    mac = json.loads((app / "tauri.conf.json").read_text())["bundle"]["macOS"]
    assert mac["hardenedRuntime"] is True
    info = plistlib.loads((app / "Info.plist").read_bytes())
    assert info["NSMicrophoneUsageDescription"].strip()
    assert "NSCameraUsageDescription" not in info
    entitlements = plistlib.loads((app / mac["entitlements"]).read_bytes())
    assert entitlements["com.apple.security.device.audio-input"] is True
    assert not entitlements.get("com.apple.security.device.camera")


def test_local_build_never_submits_to_apple(build):
    result, log, dmg = build("local")
    assert result.returncode == 0, result.stderr
    assert dmg.is_file() and "xcrun" not in log and "security" not in log


def test_only_verified_stapled_image_gets_checksum(build):
    result, log, dmg = build()
    assert result.returncode == 0, result.stderr
    assert log.count("xcrun notarytool") == 1
    assert log.count("xcrun stapler") == 2 and log.count("spctl --assess") == 2
    assert log.count("hdiutil detach") == 2
    assert log.rfind("spctl") < log.index("shasum")
    assert dmg.read_bytes() == b"unsigned+ticket"
    assert (
        Path(f"{dmg}.sha256")
        .read_text()
        .startswith(hashlib.sha256(dmg.read_bytes()).hexdigest())
    )


@pytest.mark.parametrize(
    "scenario",
    [
        "missing",
        "ambiguous",
        "no_auth",
        "adhoc",
        "no_sidecar",
        "other_team",
        "no_timestamp",
        "no_runtime",
        "missing_usage",
        "blank_usage",
        "no_audio_input",
        "wrong_arch",
    ],
)
def test_incomplete_release_never_submits(build, scenario):
    result, log, dmg = build(scenario)
    assert result.returncode != 0
    assert "xcrun notarytool" not in log
    assert not Path(f"{dmg}.sha256").exists()


@pytest.mark.parametrize(
    "scenario",
    [
        "submit_error",
        "rejected",
        "fail_staple",
        "fail_validate",
        "deny_open",
        "deny_execute",
    ],
)
def test_no_distribution_on_notary_or_gatekeeper_failure(build, scenario):
    result, log, dmg = build(scenario)
    assert result.returncode != 0
    assert "xcrun notarytool" in log
    if scenario in {"rejected", "submit_error"}:
        assert "xcrun stapler" not in log
    assert not Path(f"{dmg}.sha256").exists()


def test_workflow_has_no_unsigned_release_fallback():
    workflow = yaml.safe_load(
        (ROOT / ".github/workflows/release-apple.yml").read_text()
    )
    desktop = workflow["jobs"]["mac-desktop"]
    assert desktop["needs"] == "mac-signing"
    assert desktop["if"] == "needs.mac-signing.outputs.hosted == 'true'"
    route = workflow["jobs"]["mac-signing"]["steps"][0]
    assert "github.event_name == 'workflow_dispatch'" in route["env"]["HOSTED"]
    # A partially configured signing job must run and fail, never fall back to an unsigned release.
    assert "secrets.APPLE_CERTIFICATE_BASE64 != ''" in route["env"]["HOSTED"]
    assert "secrets.APPLE_CERTIFICATE_PASSWORD != ''" in route["env"]["HOSTED"]
    assert "needs" not in workflow["jobs"]["ios-verify"]
    steps = desktop["steps"]
    publish = next(s for s in steps if "gh release upload" in s.get("run", ""))
    sign = next(s for s in steps if s.get("run", "").endswith("ci-release-dmg.sh"))
    assert steps.index(sign) < steps.index(publish)
    assert sign["if"] == publish["if"] == "env.PUBLISH_DMG == 'true'"
    assert not sign.get("continue-on-error")
    assert "dist-mac/*" not in publish["run"]
