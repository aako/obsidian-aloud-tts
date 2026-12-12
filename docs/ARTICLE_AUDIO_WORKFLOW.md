# Article audio workflow (development candidate)

This document describes unreleased work on the single-engine candidate. It is
not a statement about the currently published plugin.

## Listening and revisions

- New readings stream original audio chunks. Ordinary playback does not build
  a concatenated recording.
- A recorded article with changed effective chunk keys opens a review before
  starting the new reading. The review distinguishes compatible cached audio,
  changed audio already available locally, and changed missing audio.
- For an older article whose source or voice has changed, use Review Current
  Whole Note in the article cache manager. This deliberately selects the
  current whole saved note rather than guessing where an old selection moved.
- Render All Missing Audio is explicit. A fresh estimate may not exceed the
  displayed character/request estimate; subsequent cache misses are bounded
  by that same approval. These are planned generation attempts, not a promise
  of provider billing or a limit on transport-level retries.
- Old original MP3s are retained. Exact older playback after the source text
  changes, a complete transactional revision switch, and pin-aware expiry
  are not yet implemented.

## Render queue

Queue for Later persists an exact article job and its bounded estimate.
No work starts automatically from the queue at startup. Run Next executes
one queued job; it revalidates the saved source, rendering identity, local
budget and available cache. Budget overrides and interrupted-request retry
approval do not carry into the queue. Remove from Queue keeps audio.

## Exclusions

Settings > Advanced > Exclusions accepts one rule per line. Examples:

```text
path: Private/
path: Example.md
property: aloud_disabled = true
view: custom-player
```

Paths are vault-relative and case-sensitive; folders use a trailing slash.
Property values are JSON scalars. New installations have no rules.
Exclusions are stored in the existing plugin settings; private custom rules
must be configured before upgrading a personalized installation.

## Storage

Delete Selected Audio removes only keys not referenced by another recorded
article or revision in the loaded cache index. Stop playback before deleting.
It does not delete legacy audio or bookmarks. This is not a distributed lock
or a pin-aware quota policy: operate on one device at a time and ensure the
cache index has synchronized before deleting.
