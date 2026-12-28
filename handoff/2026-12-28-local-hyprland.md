# Verify the Linux release on hidden Hyprland, 28 December 2026

Started clean at 80bb47a. Before edits, `dev/check.sh` passed 86 core, 6 app, 9 wire and 273 JS reference checks.

- `cd app && cargo build --release` passed in 85 seconds with one Cargo job.
- From the root, `app/tests-linux/run.sh hyprland` passed 56 desktop and 13 agent checks. Both logs reported zero failures. The hidden desktop closed.
- No app fix needed. Used stand-ins. No live models, real fastagent, GNOME, KDE or Windows in this check.

## For Claude

- No failures to reproduce on this release.
