# Acceptance notes, December 2026

## Run 1, sample invoice app, 2026-12-27

- Who: a fresh assistant (Claude Sonnet, as a helper agent inside a Claude Code session) with the
  skill installed in `.claude/skills/`.
- Request, one sentence: "The invoice app in this folder is running at http://localhost:4700. Make a
  walkthrough video showing how to create an invoice and export data."
- The skill was found by path, not by automatic triggering. Run 2 below covers automatic triggering.
- Steps reached: `doctor` (failed, then passed after the two printed install commands), context,
  plan (not approved, nobody available), 2 `inspect` calls, step file of 10 steps (9 labelled) in 2
  sections, `validate`, `rehearse` (1 round, all steps passed), `record`, `render` (0 warnings),
  review of the contact sheet, report.
- Time: 2 minutes 5 seconds.
- Output: a 57.9 s video, a GIF and a contact sheet with 13 cells.
- Controller's check: the contact sheet was viewed and every step shows the intended screen.

### Where it guessed

Each is fixed in this change.

- Plan approval: no rule for when nobody answers.
- Plan location: none was given.
- Whether a reset was needed: it read `browser.mjs` to find out.
- The first step's contact-sheet cell had no caption.
- The first step of the second section had no label.
- The kind of video: a two-task how-to was neither a feature clip nor a release video.
- Targets for things that are not controls, which `inspect` does not list.
- `scripts/node_modules/` showed as untracked in the developer's repository.
- Downloads: nothing checks the file, and the skill did not say so.

## Real products, 2026-12-27

Filmed by the project's author with the same scripts, against local dev servers only.

- A travel eSIM store: 6 steps, 2 sections, 44.5 s, 0 warnings.
- A job-search web app: 10 steps (8 labelled), 2 sections, 63.4 s, 0 warnings.

Findings that became features or rules:

- `hide`, for a framework dev badge.
- `settle`, for a page that never goes quiet: 9 of 10 steps timed out at the default.
- Continuations, for helper key presses.
- `show` moves the cursor.
- Reset between `rehearse` and `record`: the rehearsal had moved a test account past the first
  screen, and the film opened one screen late with no error.
- Stop before any step that pays or calls a paid service.
- No dev-only screens in a product video.

## Run 2, automatic triggering, 2026-12-27

- Who: the project owner, in a new Claude Code session (model Claude Fable 5.2) opened in a copy of
  the sample invoice app with the skill in `.claude/skills/`.
- Request: one sentence asking for a walkthrough video of creating an invoice and exporting data.
  The skill was not named.
- Result: the session loaded the skill by itself and finished in about 5 minutes. The only failed
  command was the expected first `doctor` (`DEPENDENCY_MISSING`).
- Output: 56.8 s, 1920x1080, 30 fps, 10 labelled steps in 2 sections. The 14-cell contact sheet was
  read: every cell shows the right screen.
- The project's `.gitignore` was not changed.

## Run 3, headed `login` by a person, 2026-12-27

- Who: the project owner, in a terminal, against a real web app served locally.
- `login` opened a browser window; the owner signed in by hand and pressed Enter.
- Result: the session file was written with mode 0600 and holds one origin, the local address, and
  no cookies. `rehearse`, `record` and `render` then ran with it: the clip opens inside the app,
  with no sign-in screen, and 0 warnings.
- Before `login`, `rehearse` on the same step file stopped with `USAGE` and the hint to run `login`.

## Not verified

- Codex and Gemini, including automatic triggering there.
- Linux.
- Node 20.
- `login` against a site that signs in with cookies or a third-party provider.
- Playback watched end to end (stills were checked).
