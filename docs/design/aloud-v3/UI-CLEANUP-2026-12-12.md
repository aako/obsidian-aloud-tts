# Cabinet UI cleanup

Design references: the user's Overcast screenshots (settings groups, audio
speed sheet, transcript and transport); actual ios.58/59 Cabinet screenshots.
Native Obsidian theme colors, not a fixed Overcast palette. Keep readable
contrast and theme inheritance, no decorative artwork or extra player engine.

- Symmetric transport: sentence position and speed/more flank previous,
  play/pause and next. Play is geometrically centered; touch targets centered
  with no decorative bezels. At narrow widths secondary controls wrap.
- More is not a duplicate transport. Speed and seek stay in the player;
  stopping a session remains an existing command-palette action. Cancel
  pending playback remains the primary transport state, not a menu action.
- Listening Options: open reader, follow text where aligned, return to spoken
  text when outside reader, sleep timer, Read from submenu. Audio: Prepare
  Audio submenu, Audio library, pronunciation dictionary. Settings: Aloud
  settings and Advanced > Playback diagnostics. Back to note remains the
  reader header action. Preserve clipboard, selection, full note, saved
  reading and existing recorded-version restart actions in Read from.
- Existing recording: shorter status label, no full vault path in ordinary
  player; keep current note reader available without claiming alignment.
- Header titles centered, grouped rows with quieter section headers,
  chevrons on navigation, native accent and surfaces, no fixed cyan.
- Audio Library: separate recording, listening/update, export and render
  actions; hide explanatory text and destructive action behind disclosures.
  Keep verification, cost approval and deletion guards unchanged.
- Revision approval: existing recording as primary safe choice, update
  estimate and actions grouped separately. No extra synthesis.
- Actual theme and physical touch geometry still need Cabinet acceptance.
  No new audio functionality or storage migration in this UI pass.

Fixed-second seeks remain in the sentence/time navigation sheet, not More.
Follow spoken text uses an accessible switch-like visual control. The prior
full UI pass at a196bf1 passed 737 plugin tests, 5 installer tests and all
build and release-asset checks (49007823530). Versioned ios.60 candidate
requires independent validation. It also carries the earlier ios.59 field
report mitigation (mobile buffer reduction, pre-append eviction, bounded
synchronous quota retry, restored historical-note Listening View). The
quota retry regression now accepts DOMException across JS realms. Physical
background playback and theme appearance remain unverified.
