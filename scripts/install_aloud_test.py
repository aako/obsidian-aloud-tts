#!/usr/bin/env python3
# filename: install_aloud_test.py
# version: 1.3.0
# timestamp: 2026-12-15 08:19:00

"""Install an explicitly selected successful Aloud PR artifact in the test vault."""
import getpass
import hashlib
import io
import json
import os
import re
import shutil
import sys
from datetime import datetime
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zipfile import ZipFile

API = "https://api.github.com/repos/aako/obsidian-aloud-tts"
VAULT = "Aloud V3 Test"
PLUGIN = "aloud-ios-fork"
FILES = ("main.js", "manifest.json", "styles.css")
DEFAULT_ARTIFACT = 16826369265
DEFAULT_SHA = "63cd8e25f6794118086b69a5e07086692e399cf9"
DEFAULT_DIGEST = "6026b83023eda7278fd95f5ce903242d79811b3a36a53edee5b8b37a061971ef"
DEFAULT_HASHES = {
    "main.js": "b364094e82205bf3760e02e922641c2401fac6f710d6bdf463c6a628307c97aa",
    "manifest.json": "9b48d21acd33a3281209258045faba7c594dbdc8d10aa963f371e510d65aec61",
    "styles.css": "2c59301ce25e708e7c409012462c73d9145d514d3762c3c6f3e52935655b8e72",
}


def fetch(path, token, limit=20_000_000):
    request = Request(API + path, headers={
        "Accept": "application/vnd.github+json",
        "User-Agent": "Aloud-iPhone-Test-Installer",
    })
    # Do not forward the GitHub credential to the signed archive URL.
    request.add_unredirected_header("Authorization", "Bearer " + token)
    with urlopen(request, timeout=60) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise RuntimeError("Download exceeded the expected size limit.")
    return data


def api(path, token):
    return json.loads(fetch(path, token))


def choose_artifact(pr, token):
    pull = api(f"/pulls/{pr}", token)
    head = pull["head"]["sha"]
    query = urlencode({
        "head_sha": head, "event": "pull_request",
        "status": "success", "per_page": 100,
    })
    runs = api("/actions/runs?" + query, token)["workflow_runs"]
    for run in runs:
        if (run.get("name") != "Aloud - Verify and publish"
                or run.get("conclusion") != "success"
                or run.get("head_sha") != head):
            continue
        prefix = f'aloud-pr-{pr}-{run["id"]}-'
        artifacts = api(f'/actions/runs/{run["id"]}/artifacts?per_page=100',
                        token)["artifacts"]
        matches = [a for a in artifacts if a["name"].startswith(prefix)
                   and not a["expired"]
                   and a.get("workflow_run", {}).get("head_sha") == head]
        if matches:
            matches.sort(key=lambda a: a["created_at"], reverse=True)
            return matches[0], head
    raise RuntimeError("No unexpired successful test artifact for the current PR head.")


def main():
    args = sys.argv[1:]
    from_stdin = "--stdin" in args
    if from_stdin:
        args.remove("--stdin")
    if len(args) > 1 or (args and not args[0].isdigit()):
        raise ValueError("Usage: python install_aloud_test.py [--stdin] [PR_NUMBER]")
    vault = Path.cwd().resolve()
    print("[1/6] Checking test vault", flush=True)
    if vault.name != VAULT or not (vault / ".obsidian").is_dir():
        raise RuntimeError(f"Expected {VAULT!r}; current folder: {vault}")

    if from_stdin:
        token = sys.stdin.read(4096).strip()
    else:
        token = (os.environ.get("GH_TOKEN") or getpass.getpass(
            "GitHub read-only token (not saved): ")).strip()
    if not re.fullmatch(r"(?:github_pat_|ghp_)[A-Za-z0-9_]+", token):
        raise RuntimeError("Expected a GitHub personal access token. Check clipboard.")

    print("[2/6] Selecting verified CI artifact", flush=True)
    if args:
        pr = int(args[0])
        artifact, head = choose_artifact(pr, token)
    else:
        pr = 75
        head = DEFAULT_SHA
        artifact = api(f"/actions/artifacts/{DEFAULT_ARTIFACT}", token)
        if (artifact.get("digest") != "sha256:" + DEFAULT_DIGEST
                or artifact.get("workflow_run", {}).get("head_sha") != head):
            raise RuntimeError("Pinned artifact metadata does not match.")
    digest = artifact.get("digest", "")
    if (artifact.get("expired") or not re.fullmatch(r"sha256:[a-f0-9]{64}", digest)):
        raise RuntimeError("Artifact expired or lacks a valid SHA-256 digest.")
    print(f'      PR #{pr} / {head[:12]} / {artifact["name"]}', flush=True)

    print("[3/6] Downloading and verifying archive", flush=True)
    archive = fetch(f'/actions/artifacts/{artifact["id"]}/zip', token)
    if hashlib.sha256(archive).hexdigest() != digest.split(":", 1)[1]:
        raise RuntimeError("Archive SHA-256 mismatch. Nothing changed.")
    with ZipFile(io.BytesIO(archive)) as z:
        if sorted(z.namelist()) != sorted((*FILES, "LICENSE.txt")):
            raise RuntimeError("Unexpected artifact contents. Nothing changed.")
        payload = {name: z.read(name) for name in FILES}
    if not args:
        for name, expected in DEFAULT_HASHES.items():
            if hashlib.sha256(payload[name]).hexdigest() != expected:
                raise RuntimeError(f"CI file SHA-256 mismatch: {name}")
    manifest = json.loads(payload["manifest.json"])
    if (manifest.get("id") != PLUGIN
            or not re.fullmatch(r"\d+\.\d+\.\d+-ios\.\d+", manifest.get("version", ""))
            or not all(payload.values())):
        raise RuntimeError("Invalid plugin payload. Nothing changed.")

    print("[4/6] Backing up current plugin files", flush=True)
    target = vault / ".obsidian" / "plugins" / PLUGIN
    backup = (vault / ".obsidian" / "aloud-test-backups"
              / datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
    if not target.resolve().is_relative_to(vault) or not backup.resolve().is_relative_to(vault):
        raise RuntimeError("Plugin or backup destination resolves outside test vault.")
    if any((target / name).is_symlink() for name in FILES):
        raise RuntimeError("Refusing symlinked plugin files.")
    backup.mkdir(parents=True)
    for name in FILES:
        source = target / name
        if source.exists():
            shutil.copy2(source, backup / name)
    target.mkdir(parents=True, exist_ok=True)

    touched = []
    try:
        print("[5/6] Installing test build", flush=True)
        for name in FILES:
            touched.append(name)
            (target / name).write_bytes(payload[name])
        print("[6/6] Verifying installed files", flush=True)
        for name in FILES:
            if (target / name).read_bytes() != payload[name]:
                raise RuntimeError(f"Installed file differs: {name}")
    except Exception:
        print("Install failed. Attempting restoration from backup.", flush=True)
        for name in touched:
            old = backup / name
            if old.exists():
                shutil.copy2(old, target / name)
            else:
                (target / name).unlink(missing_ok=True)
        raise

    print(f'Installed {manifest["version"]} — PR #{pr} / {head[:12]}', flush=True)
    print(f"Backup: {backup}", flush=True)
    print("Restart Obsidian. Settings and recordings were not changed.", flush=True)


if __name__ == "__main__":
    main()
