import re
import subprocess
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[1]
COMPOSE_FILE = ROOT / "docker" / "docker-compose.yml"


def test_default_compose_uses_native_image_and_preserves_upgrade_volume() -> None:
    compose = yaml.safe_load(COMPOSE_FILE.read_text(encoding="utf-8"))
    service = compose["services"]["cccc"]

    assert service["build"]["dockerfile"] == "docker/Dockerfile"
    assert service["ports"] == ["127.0.0.1:${CCCC_PORT:-8848}:8848"]
    assert "cccc-data:/data" in service["volumes"]
    assert compose["volumes"]["cccc-data"]["external"] is True


def test_build_uses_immutable_images_and_no_proxy_instructions() -> None:
    dockerfile = (ROOT / "docker/Dockerfile").read_text()
    stages = re.findall(r"^FROM (\S+)", dockerfile, re.M)
    assert len(stages) == 3
    assert all(re.fullmatch(r"[^@]+@sha256:[0-9a-f]{64}", image) for image in stages)
    assert not re.search(r"\bhttps?_proxy\b", dockerfile, re.I)
    assert not re.search(r"curl .*\|\s*(?:ba)?sh", dockerfile)
    for package in ("@anthropic-ai/claude-code", "@openai/codex", "@factory/cli"):
        assert re.search(rf"{re.escape(package)}@\d+\.\d+\.\d+\s", dockerfile)


def test_private_build_inputs_are_excluded_but_templates_remain_trackable(tmp_path: Path) -> None:
    rules = (ROOT / ".dockerignore").read_text().splitlines()
    rules = [rule for rule in rules if rule and not rule.startswith("#")]
    assert rules[0] == "**"
    exclusions = set(rules[1 + max(i for i, rule in enumerate(rules) if rule.startswith("!")):])
    assert {"**/.env", "**/.env.*", "**/.npmrc", "**/*.p8", "**/*.pem"} <= exclusions

    (tmp_path / ".gitignore").write_bytes((ROOT / ".gitignore").read_bytes())
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    private = ["web/.env.local", ".env.production", "sign/key.p8", "sign/cert.pem", ".npmrc"]
    samples = ["docker/.env.example", "web/.env.sample"]
    result = subprocess.run(
        ["git", "-c", "core.excludesFile=/dev/null", "check-ignore", "--no-index", "--stdin"],
        cwd=tmp_path, input="\n".join(private + samples) + "\n",
        capture_output=True, text=True, check=True,
    )
    assert result.stdout.splitlines() == private
