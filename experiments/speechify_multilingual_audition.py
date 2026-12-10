#!/usr/bin/env python3
# filename: speechify_multilingual_audition.py
# version: 0.1.0
# timestamp: 2026-12-10 00:58:00
"""Small, explicitly authorized Speechify A/B audition; never modifies Aloud."""
import base64
import datetime
import getpass
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.request

ENDPOINT = "https://api.speechify.ai/v1/audio/speech"
SENTENCE = "Lacan discusses jouissance in this passage."
TAGGED = (
    '<speak><lang xml:lang="fr-FR">Lacan</lang> discusses '
    '<lang xml:lang="fr-FR">jouissance</lang> in this passage.</speak>'
)
CASES = [
    ("01-english-32", {"model": "simba-3.2", "input": SENTENCE}),
    ("02-english-35", {"model": "simba-3.5", "language": "en-US", "input": SENTENCE}),
    ("03-voice-default-35", {"model": "simba-3.5", "input": SENTENCE}),
    ("04-ipa-control", {
        "model": "simba-3.5", "language": "en-US", "input": SENTENCE,
        "pronunciations": [{"text": "Lacan", "ipa": "l ə k ˈɑː n"}],
    }),
    ("05-french-word-control", {
        "model": "simba-3.5", "language": "fr-FR", "input": "Lacan. Jouissance.",
    }),
    ("06-french-sentence-control", {
        "model": "simba-3.5", "language": "fr-FR", "input": SENTENCE,
    }),
    ("07-experimental-ssml", {"model": "simba-3.5", "input": TAGGED}),
]


def credentials():
    config = Path.home() / (
        "Library/Mobile Documents/iCloud~md~obsidian/Documents/"
        "Cabinet/.obsidian/plugins/aloud-ios-fork/data.json"
    )
    override = os.environ.get("ALOUD_SETTINGS")
    if override:
        config = Path(override).expanduser()
    settings = {}
    if config.is_file():
        settings = json.loads(config.read_text(encoding="utf-8"))
        print("Using local Aloud settings for voice and credentials.")
    elif override:
        raise FileNotFoundError("ALOUD_SETTINGS file not found.")
    voice = os.environ.get("SPEECHIFY_VOICE_ID") or settings.get("speechifyVoice")
    token = os.environ.get("SPEECHIFY_API_KEY") or settings.get("speechifyApiKey")
    if not voice:
        voice = input("Speechify voice ID: ").strip()
    if not token:
        token = getpass.getpass("Speechify API key: ").strip()
    if not isinstance(voice, str) or not voice.strip():
        raise ValueError("Voice ID is required.")
    if not isinstance(token, str) or not token.strip():
        raise ValueError("API key is required.")
    return voice.strip(), token.strip()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def synthesize(payload, token):
    request = urllib.request.Request(
        ENDPOINT,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        opener = urllib.request.build_opener(NoRedirect())
        with opener.open(request, timeout=60) as response:
            raw = response.read(8 * 1024 * 1024 + 1)
            if len(raw) > 8 * 1024 * 1024:
                raise RuntimeError("Unexpectedly large response; no retry.")
    except urllib.error.HTTPError as error:
        code = ""
        try:
            detail = json.loads(error.read(65536))
            candidate = detail.get("error", {}).get("code", "")
            if isinstance(candidate, str) and candidate.replace("_", "").isalnum():
                code = " (" + candidate[:80] + ")"
        except (ValueError, AttributeError, TypeError):
            pass
        raise RuntimeError(f"Speechify HTTP {error.code}{code}; no retry.") from None
    except (urllib.error.URLError, TimeoutError):
        raise RuntimeError("Transport failed; request may have been billed. No retry.") from None
    data = json.loads(raw)
    if data.get("audio_format") != "mp3":
        raise RuntimeError("Unexpected audio format; no retry.")
    audio = base64.b64decode(data["audio_data"], validate=True)
    if len(audio) < 4 or not (
        audio.startswith(b"ID3") or (audio[0] == 255 and audio[1] & 224 == 224)
    ):
        raise RuntimeError("Invalid MP3 response; no retry.")
    return audio


def main():
    args = sys.argv[1:]
    if args not in ([], ["--run"]):
        raise ValueError("Usage: speechify_multilingual_audition.py [--run]")
    total = sum(len(case["input"]) for _, case in CASES)
    print(f"Seven fixed samples; {total} input characters including SSML markup.")
    print("Direct API calls are outside Aloud's local usage ledger.")
    for name, payload in CASES:
        print(f"  {name}: {payload['model']} / {payload.get('language', 'omitted')}")
    if not args:
        print("Dry run only. Supply --run to authorize the seven requests.")
        return
    voice, token = credentials()
    print(f"Voice: {voice}")
    if input("Generate the seven samples? Type YES: ").strip() != "YES":
        print("Cancelled; no requests made.")
        return
    root = Path.home() / "Work" / "Temp"
    root.mkdir(parents=True, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    directory = root / ("speechify-multilingual-" + stamp)
    directory.mkdir()
    report = directory / "requests.jsonl"
    print(f"Output: {directory}", flush=True)
    for index, (name, case) in enumerate(CASES, 1):
        payload = dict(case, voice_id=voice, audio_format="mp3")
        print(f"[{index}/{len(CASES)}] {name}", flush=True)
        with report.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps({"sample": name, "request": payload}, ensure_ascii=False) + "\n")
        try:
            audio = synthesize(payload, token)
            with (directory / (name + ".mp3")).open("xb") as stream:
                stream.write(audio)
        except Exception:
            print(f"Stopped at {name}. Earlier samples remain in {directory}.", flush=True)
            raise
        with report.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps({"sample": name, "bytes": len(audio), "status": "saved"}) + "\n")
    print(f"All samples saved: {directory}")


if __name__ == "__main__":
    main()
