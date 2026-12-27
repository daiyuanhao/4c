"""Test the Mac update packaging boundary with a fake DMG and no signing identities."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
MAC = ROOT / "apps/mac-tauri"
pytestmark = pytest.mark.skipif(os.name == "nt", reason="Mac packaging uses Bash")

TOOL = r"""#!/bin/bash
set -eu
cmd=${0##*/}
echo "$cmd ${1:-} ${2:-}" >> "$LOG"
if [[ "$cmd $1" != "cargo tauri" ]]; then
  [[ -z "${TAURI_SIGNING_PRIVATE_KEY_PATH:-}" ]] || exit 2
fi
case "$cmd" in
  plutil)
    if [[ "$2" == CFBundleIdentifier ]]; then echo ai.dweb.4c.mac
    elif [[ "$2" == CFBundleShortVersionString && "$SCENARIO" == wrong_version ]]; then echo 0.1.0
    else echo 1.2.3; fi ;;
  hdiutil)
    if [[ "$1" == attach ]]; then
      [[ "$2 $3 $4" == "-nobrowse -readonly -mountpoint" ]] || exit 2
      bin="$5/4C.app/Contents/MacOS"
      mkdir -p "$bin"
      touch "$bin/cccc-mac-tauri" "$bin/cccc"
      chmod +x "$bin/cccc-mac-tauri" "$bin/cccc"
    fi ;;
  ditto) cp -R "$1" "$2" ;;
  xcrun)
    [[ "$1" == stapler ]] || exit 2
    if [[ "$2" == staple ]]; then
      [[ "$3" != */mount/* && "$SCENARIO" != ticket_failure ]] || exit 2
      touch "$3/Contents/ticket"
    elif [[ "$3" == *.app ]]; then
      [[ "$3" == */verify/* && -e "$3/Contents/ticket" ]] || exit 2
    fi ;;
  codesign) [[ "$SCENARIO" != signature_failure ]] ;;
  spctl) [[ "$SCENARIO" != gatekeeper_failure ]] ;;
  shasum) [[ "$SCENARIO" != checksum_failure ]] ;;
  cargo)
    if [[ "$1" == tauri ]]; then
      [[ "$2 $3 $4 $5" == "signer sign --app-version 1.2.3" && -s "$6" ]] || exit 2
      [[ -s "$TAURI_SIGNING_PRIVATE_KEY_PATH" && "$SCENARIO" != signer_failure ]] || exit 2
      echo fixture > "$6.sig"
    else
      [[ "$*" == *"update_manifest"* && "$SCENARIO" != wrong_key ]] || exit 2
      echo '{"version":"1.2.3"}'
    fi ;;
esac
"""


@pytest.mark.parametrize(
    "scenario",
    ["success", "checksum_failure", "ticket_failure", "wrong_version", "signature_failure",
     "gatekeeper_failure", "signer_failure", "wrong_key"],
)
def test_update_uses_notarized_copy_and_publishes_only_verified_files(tmp_path, scenario):
    tools = tmp_path / "tools"
    tools.mkdir()
    for cmd in "shasum plutil hdiutil ditto xcrun codesign spctl cargo".split():
        script = tools / cmd
        script.write_text(TOOL)
        script.chmod(0o755)
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    (tmp_path / "src-tauri").mkdir()
    script = scripts / "package-update.sh"
    shutil.copyfile(MAC / "scripts" / script.name, script)
    dmg = tmp_path / "4C_1.2.3_aarch64.dmg"
    dmg.write_text("fixture")
    log = tmp_path / "log"
    (tmp_path / "fixture-input").write_text("fixture")
    result = subprocess.run(
        ["bash", script, dmg],
        env={
            "PATH": f"{tools}:/usr/bin:/bin",
            "LOG": str(log),
            "SCENARIO": scenario,
            "TAURI_UPDATER_PUBKEY": "fixture",
            "TAURI_SIGNING_PRIVATE_KEY_PATH": str(tmp_path / "fixture-input"),
        },
        capture_output=True, text=True, timeout=15,
    )
    assert not list(tmp_path.glob(".4c-update.*"))
    outputs = [tmp_path / f"4C_1.2.3_aarch64.app.tar.gz{suffix}" for suffix in ("", ".sig")]
    outputs.append(tmp_path / "latest.json")
    if scenario == "success":
        assert result.returncode == 0, result.stderr
        assert all(file.stat().st_size for file in outputs)
        calls = log.read_text()
        assert calls.index("hdiutil detach") < calls.index("xcrun stapler staple")
        assert calls.index("spctl --assess --type") < calls.index("cargo tauri signer")
        assert "notarytool" not in calls
    else:
        assert result.returncode != 0
        assert not any(file.exists() for file in outputs)


def test_update_manifest_uploaded_last_and_signing_key_is_isolated():
    workflow = yaml.safe_load((ROOT / ".github/workflows/release-apple.yml").read_text())
    steps = workflow["jobs"]["mac-desktop"]["steps"]
    signing = [s for s in steps if "TAURI_SIGNING_PRIVATE_KEY" in s.get("env", {})]
    assert len(signing) == 1 and "package-update.sh" in signing[0]["run"]
    release = next(s for s in steps if "gh release upload" in s.get("run", ""))
    assert release["if"] == signing[0]["if"] == "env.PUBLISH_DMG == 'true'"
    assert steps.index(signing[0]) < steps.index(release)
    assert release["run"].index('"$archive.sig"') < release["run"].index("dist-mac/latest.json")
