# ios.59 — Cabinet field-test beta

Based on the published ios.58, not a database upgrade. The first Cabinet report
confirmed retained credentials/dictionary, local usage ledger and a complete
247-chunk historical recording. Cached playback started at 17:22:33 UTC and
failed at 17:23:28 UTC. Native append failed at media time 86.47 seconds;
the subsequent play attempt encountered the unsafe append epoch and paused.
No new locally recorded Speechify usage occurred.

Changes: explicit Play rebuilds the unsafe append epoch from the current
chunk rather than re-appending into ambiguous native state; recorded playback
remains cache-only. Native failure diagnostics include a sanitized error class.
Compact revision review prioritizes existing recording and verified cost.
Mobile dock reserves measured DOM navbar overlap; reader hides duplicate DOM
close control. Idle diagnostics distinguish unloaded from paused.

Code candidate 56db04a: 734 plugin tests in 87 files and 5 installer fixtures
passed; run 49004236966. Versioned candidate must independently pass release
workflow before publication. No local inference runtime, database migration,
cache deletion or new paid synthesis.

Physical iPhone testing is outstanding: exact native append failure cause
unknown; native OS controls outside DOM may still obscure the interface.
If failure recurs, press Play once and report the resulting diagnostics.
Verify no repeated or missing chunks, existing recording still cache-only,
and UI safe areas. Do not approve synthesis simply to work around a playback
failure. BRAT rollback: ios.58 (or ios.57 if needed), with existing metadata
backup precautions in BRAT_BETA.md. Never overwrite the existing release tag.
