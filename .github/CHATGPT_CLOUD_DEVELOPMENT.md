# Direct ChatGPT cloud development pilot

Purpose: validate direct source delivery from ChatGPT to GitHub Actions without a local Mac, another coding agent, or changes to the production release process.

## Pilot procedure

1. Read current main and relevant source files. Record the exact base commit.
2. Create an isolated branch from that commit.
3. Commit the proposed source and regression tests to that branch. For a multi-file change, prefer one atomic Git tree/commit and a non-forced ref update.
4. Open a pull request against main. Inspect the exact head SHA and the existing Validate source and build job.
5. If CI fails, inspect job logs and amend the proposal with a new commit; do not bypass tests.
6. Inspect the verified PR artifact. Real-device behavior still requires testing in Obsidian on the target device.
7. Merge only an approved change with verified checks. Preserve the existing explicit release dispatch and immutable version/tag rules in ALOUD_RELEASE.md.

## Boundaries

- This pilot changes documentation only; no plugin version bump, runtime changes, or release.
- GitHub remains the source of truth. No credentials in chat or repository files.
- No direct commits to main, forced ref updates, or replacement of existing releases.
- The local aloud_apply path remains a fallback until cloud submission, verification and publication have been demonstrated.
- Do not equate passing CI with successful iOS runtime acceptance.
- Record the final commit, CI run, remaining risks and exact next action in the development conversation.
