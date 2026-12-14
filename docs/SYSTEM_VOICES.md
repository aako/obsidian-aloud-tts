# System voices: feasibility and acceptance

Aloud does not currently use Apple's built-in speech synthesizer as a
provider. Do not add a separate direct-speech playback engine to the
single-engine beta just to make system voices available.

## Probe the actual Obsidian host

Run **Aloud: Advanced: Inspect system voices** in the isolated test vault.
Refresh if the first list is empty. The report lists the voices exposed
by Web Speech, whether the host identifies them as local, and their
languages. It contains no note contents, credentials or voice URIs.
Copying is explicit. Enumeration does not speak or synthesize audio.
A listed voice is not proof of audible playback, offline availability,
or lock-screen behavior.

Repeat after downloading a higher-quality system voice and restarting
Obsidian. Compare macOS and iOS. On iOS, WebKit has historically restricted
the voices it exposes, including downloaded Enhanced/Premium voices.

## Prefer generated audio data

Native AVSpeechSynthesizer can emit audio buffers through its write
callback. That is compatible in principle with the existing chunk-player
architecture after conversion into a supported audio format. Obsidian's
JavaScript plugin does not have a general AVFoundation bridge. A native
helper or a host-supported bridge is required for that approach.

The Web Speech API speaks directly; it does not return encoded audio
buffers for the existing MediaSource player or for MP3 exports. Direct
speech would require separate transport, seek and media-session semantics.

On macOS, the system say command can be used by a local helper to generate
audio files. It is not available as a subprocess from an iOS plugin. A
Mac-hosted compatible API is another possible option, but it is not
on-device iPhone synthesis.

## Storage policy for any future implementation

On-device synthesis should not persist generated audio by default. Keep
bounded temporary buffers and text-based bookmarks; only create durable
audio when the user explicitly saves or exports a recording. Temporary
audio must not silently become an article-cache job or count against a
cloud provider allowance. A network-backed voice must not be treated
as local merely because it appears in the system voice list.

Do not enable this provider until the target host has demonstrated voice
availability, bounded buffering, repeatable output, cancellation, seeking,
and acceptable locked-screen playback. No native helper is bundled or
installed by this capability check.

References:
- https://developer.apple.com/documentation/avfaudio/avspeechsynthesizer/
- https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesis
- https://bugs.webkit.org/show_bug.cgi?id=290497
- https://community.obsidian.md/plugins/pronounce
