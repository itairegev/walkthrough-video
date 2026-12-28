# walkthrough-video

An agent skill that lets a coding assistant film your web app and produce an explanatory video. The
assistant writes a JSON step file. The scripts check it against the running app, film it with a
headless browser, and draw a cursor, zoom, highlights, numbered step labels and captions on top. No
video-generation model, API key or account.

![A 41-second walkthrough of a travel eSIM site, filmed and labelled by the skill](docs/media/demo.gif)

The clip above was filmed from a real site: 5 steps, no manual editing.

Output: a 1920x1080 MP4, a GIF, a contact sheet for review and, on request, one clip per section.
Changing a label, caption or theme needs a re-render only, not a new filming.

## Requirements

Node 20 or newer, ffmpeg and ffprobe. The dependencies are `playwright` (with Chromium) and `ajv`.
Developed on macOS, where the full test suite was run with Node 26 and the unit tests with Node 22.
Linux and Node 20 are untested, and so is Windows.

## Install

The scripts have a test suite and were used to film two real web apps. In a new Claude Code session
the skill loaded by itself from a one-sentence request and produced a finished video. A person has
run the `login` command once. The Codex and Gemini installs follow the Agent Skills layout but are
untested. See the
[acceptance notes](docs/acceptance-2026-12.md).

```sh
npx skills add itairegev/walkthrough-video
gemini skills install https://github.com/itairegev/walkthrough-video
```

Or copy the folder `skills/walkthrough-video` into your project's `.claude/skills/` (Claude Code) or
`.agents/skills/` (Codex, Gemini). Then run `npm install` and `npx playwright install chromium` in
its `scripts/` folder, and ask your assistant for a walkthrough video of your app.

## Quick start

Films the sample app. Run from the root of a clone of this repository.

```sh
(cd skills/walkthrough-video/scripts && npm install && npx playwright install chromium)
W=skills/walkthrough-video/scripts/cli.mjs
F=examples/sample-app/walkthroughs/create-invoice.json
node examples/sample-app/serve.mjs 4173 &
node $W doctor
node $W validate $F
node $W rehearse $F
node $W record $F
node $W render $F --sections
kill %1
```

The videos are in `examples/sample-app/walkthroughs/out/`.

## Documentation

- [Workflow and rules](skills/walkthrough-video/SKILL.md)
- [Step file](skills/walkthrough-video/references/step-file.md)
- [Sign-in](skills/walkthrough-video/references/sign-in.md)
- [Themes](skills/walkthrough-video/references/themes.md)
- [Troubleshooting](skills/walkthrough-video/references/troubleshooting.md)

## Projects this one learned from

| Project | What this project took from it |
|---|---|
| playwright-presenter | plan in plain words first; exactly-one-visible-element rule; caption-after-evidence rule; origin-scoped owner-only session file; still-stretch trimming; drift check between skill text and code |
| webreel | the idea of a curved, eased cursor move; one cursor position per footage frame; raw footage kept, composite made separately |
| testreel | the clamp that keeps the zoomed picture on the page; cursor shape detection; zoom timed to the cursor move |
| tabretake | error codes with recovery hints; control inventory; contact sheet and review warnings; doctor contents; strict schema; `agents/openai.yaml` |
| HyperFrames skills | approval gate before building; contact-sheet reading; "not verified" in the report; caption band kept clear of content |

## Licence

MIT. See [LICENSE](LICENSE).
