#!/usr/bin/env python3
# filename: install_kokoro_assets.py
# version: 0.1.0
# timestamp: 2026-12-12 10:18:50

"""Prepare selected Kokoro weights and voice in an existing vault, without inference."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.request import urlopen

BLOCK = 1024 * 1024
MANIFEST = Path(__file__).resolve().parents[1] / "packages/obsidian/src/kokoro-assets.json"


def checked_path(root, relative):
    parts = relative.split("/")
    if any(not part or part.startswith(".") or "\\" in part or ":" in part
           for part in parts):
        raise ValueError("Unsafe asset path")
    path = root
    for part in parts:
        path = path / part
        if path.is_symlink():
            raise ValueError(f"Refusing symlink: {path}")
    return path


def verify(path, asset):
    if path.is_symlink() or not path.is_file():
        return False
    if path.stat().st_size != asset["size"]:
        return False
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while block := stream.read(BLOCK):
            digest.update(block)
    return digest.hexdigest() == asset["sha256"]


def download_asset(target, asset, url, staging, opener=urlopen):
    if target.exists() or target.is_symlink():
        if verify(target, asset):
            return
        raise RuntimeError(f"Existing asset is not verified: {target}")
    staging.mkdir(parents=True, exist_ok=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix="aloud-kokoro-", suffix=".part", dir=staging)
    staged = Path(name)
    validated = False
    installed = False
    try:
        with os.fdopen(fd, "wb") as output, opener(url, timeout=60) as response:
            digest = hashlib.sha256()
            total = 0
            while block := response.read(BLOCK):
                total += len(block)
                if total > asset["size"]:
                    raise ValueError("Download exceeds expected size")
                output.write(block)
                digest.update(block)
                print(f"\r  {total / 1e6:.1f}/{asset['size'] / 1e6:.1f} MB "
                      f"({100 * total / asset['size']:.1f}%)", end="", flush=True)
            output.flush()
            os.fsync(output.fileno())
        print()
        if total != asset["size"] or digest.hexdigest() != asset["sha256"]:
            raise ValueError("Download failed size or SHA-256 verification")
        if not verify(staged, asset):
            raise ValueError("Staged file failed read-back verification")
        validated = True
        # No overwrite: hard-link publication is atomic on supported local
        # filesystems. If the vault cannot support it, retain the verified
        # staging file for explicit manual import instead of unsafe copying.
        try:
            os.link(staged, target)
        except FileExistsError:
            if not verify(target, asset):
                raise RuntimeError(f"Asset appeared during download: {target}")
        except OSError as error:
            raise RuntimeError(
                f"Cannot publish without overwriting. Verified file retained: {staged}"
            ) from error
        installed = True
        print(f"  Verified: {target}")
    finally:
        if installed or not validated:
            staged.unlink(missing_ok=True)
        else:
            print(f"  Verified staging file retained: {staged}", flush=True)


def plan(vault, manifest, precision, voice):
    if not (vault / ".obsidian").is_dir():
        raise ValueError("Select the root of an existing Obsidian vault")
    folder = checked_path(vault, f"{manifest['root']}/v1.0-{precision}")
    assets = [manifest["weights"][precision], manifest["voices"][voice]]
    result = []
    for asset in assets:
        if (not isinstance(asset["size"], int) or asset["size"] <= 0
                or not re.fullmatch(r"[a-f0-9]{64}", asset["sha256"])):
            raise ValueError("Invalid asset manifest")
        target = checked_path(folder, asset["path"])
        present = target.exists() or target.is_symlink()
        status = "verified" if present and verify(target, asset) else (
            "conflict" if present else "missing"
        )
        result.append((asset, target, status))
    return result


def main():
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("vault", type=Path)
    parser.add_argument("--precision", choices=manifest["weights"], default="fp32")
    parser.add_argument("--voice", choices=manifest["voices"], default="am_michael")
    parser.add_argument("--apply", action="store_true",
                        help="Download missing assets; default is read-only")
    args = parser.parse_args()
    vault = args.vault.expanduser().resolve(strict=True)
    items = plan(vault, manifest, args.precision, args.voice)
    for asset, target, status in items:
        print(f"{status:>8}  {asset['size'] / 1e6:8.1f} MB  {target}")
    if any(status == "conflict" for _, _, status in items):
        raise RuntimeError("Existing unverified assets; no downloads attempted")
    missing = [item for item in items if item[2] == "missing"]
    if not args.apply:
        print(f"Preview only: {sum(a['size'] for a, _, _ in missing) / 1e6:.1f} MB missing.")
        return
    staging = Path.home() / "Work" / "Temp"
    for index, (asset, target, _) in enumerate(missing, 1):
        print(f"[{index}/{len(missing)}] {asset['path']}", flush=True)
        url = (f"https://huggingface.co/{manifest['repository']}/resolve/"
               f"{manifest['revision']}/{asset['path']}")
        download_asset(target, asset, url, staging)
    print("Selected weights and voice verified. Runtime and tokenizer not installed.")


if __name__ == "__main__":
    main()
