# Step file

One JSON file per video, by default in `walkthroughs/` in the developer's project. The file name
without `.json` names the video and its outputs. Unknown fields are errors.

The "project folder" below is the folder that contains `walkthroughs/`, or the step file's own folder
when it is not under one.

## Example

```json
{
  "title": "Create your first invoice",
  "baseUrl": "http://localhost:4173",
  "sections": [
    {
      "title": "Create an invoice",
      "steps": [
        { "id": "open", "action": "goto", "url": "/", "label": "Open your invoices" },
        { "id": "new", "action": "click", "target": "role=button[name='New invoice']",
          "label": "Start a new invoice",
          "comment": "Every invoice starts from this button." },
        { "id": "customer", "action": "type", "target": "label=Customer", "value": "Acme Ltd",
          "label": "Name the customer" }
      ]
    }
  ]
}
```

## Top level

| Field | Required | Meaning |
|---|---|---|
| `title` | yes | Text of the title card. |
| `baseUrl` | yes | Where the app runs. Starts with `http://` or `https://`. |
| `sections` | yes | At least one section. |
| `viewport` | no | Size of the filmed page, with both `width` and `height`. Default 1440x900. |
| `auth` | no | Saved session to start with. See [sign-in.md](sign-in.md). |
| `setup` | no | Shell commands, run one by one in the project folder before `rehearse` and before `record`. Use them to seed or reset data, so the flow can be repeated. Each command must finish, within 5 minutes, and must not start a server. They do not start the app. |
| `hide` | no | CSS selectors of elements to leave out of the film. See "Hiding elements". |
| `settle` | no | How long a step waits for the page to go quiet. See "Waiting". |
| `theme` | no | Name of a theme, default `default`. See [themes.md](themes.md). |

Inside `viewport`, `auth` and `settle`:

| Field | Meaning |
|---|---|
| `width` | Viewport width in CSS pixels. |
| `height` | Viewport height in CSS pixels. |
| `storageState` | Path of the session file, relative to the project folder. |
| `timeoutMs` | Longest wait in milliseconds, 0 to 30000. Default 5000. |

## Sections

| Field | Required | Meaning |
|---|---|---|
| `title` | yes | Text of the section card, and part of the section clip's file name. |
| `steps` | yes | At least one step. |

## Steps

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Lowercase letters, digits and hyphens. Unique in the file. |
| `action` | yes | One of the actions below. |
| `target` | by action | Element the step is about. See "Targets". |
| `url` | `goto` | Path added to `baseUrl`, such as `/invoices`. Not a full URL. |
| `value` | `type`, `select` | Text to type, or the option to select (its value or its label). |
| `key` | `press` | Key name as Playwright writes it: `Enter`, `Escape`, `Tab`, `Meta+K`. |
| `x` | no | `scroll` only: pixels to scroll the window sideways. |
| `y` | `scroll` without `target` | `scroll` only: pixels to scroll the window down (negative: up). |
| `ms` | `wait` | Milliseconds to wait. |
| `label` | no | Short step title, shown with its number. One line. |
| `comment` | no | Caption sentence, 110 characters at most before a warning. Two lines. |
| `zoom` | no | `"auto"` (default), `"none"`, or a factor from 1 to 2. |
| `highlight` | no | Box around the target. Default: on when the step has a target and a `label` or `comment`. |
| `hold` | no | Extra milliseconds to stay on the result. Default 0. |
| `narration` | no | Reserved. Accepted and ignored: there is no voiceover. |

`"zoom": "auto"` zooms 1.5 times on `click`, `type`, `select`, `hover` and `show` when the target is
narrower than 60% of the viewport width. A number zooms that much on any step that has a target.

## Actions

| Action | Needs | What it does |
|---|---|---|
| `goto` | `url` | Opens `baseUrl` + `url`. |
| `click` | `target` | Moves the cursor to the target and clicks it. |
| `type` | `target`, `value` | Clicks the field, keeps what is there and types the value at the end, key by key. |
| `press` | `key` | Presses the key on whatever has the focus. A `target` here does not move the focus. |
| `select` | `target`, `value` | Picks an option of a `<select>`. |
| `hover` | `target` | Moves the cursor over the target. |
| `scroll` | `y` or `target` | With `target`, scrolls it into view. With `y` (and `x`), scrolls the window. |
| `wait` | `ms` | Waits that long. The video shows only the first second, then the result; use `hold` to stay on a result. |
| `waitFor` | `target` | Waits up to 15 seconds for the target to be visible. |
| `show` | `target` | Moves the cursor to the target without clicking. |

## Targets

A target must match exactly one visible element. Hidden matches do not count. In order of preference:

| Form | Example |
|---|---|
| Role and name | `role=button[name='Save invoice']` |
| Field label (whole label, exact) | `label=Customer` |
| Text | `text=Export CSV` |
| CSS selector | `#export`, `tr:has-text('INV-1040') >> role=button[name='Open']` |

`text=Export CSV` matches any text that contains those words, ignoring case. `text="Export CSV"`
(quoted) is exact and case-sensitive, as the text is written in the page (CSS such as
`text-transform` changes what is shown, not what is matched). It must be the whole of one piece of text, so a sentence that
a child element such as `<b>` splits does not match as a whole.

`inspect <url>` lists the visible controls of a page. Use the `locator` of an entry as the `target`.
It does not run `setup` or apply `hide`.

A target is waited for up to 5 seconds (15 for `waitFor`). `click`, `select` and `hover` then have
5 seconds to act. `type` has 5 seconds to click the field, then types at 60 ms a character, with a
limit of 5 seconds plus 60 ms for each character of the value. `goto` has Playwright's default of 30
seconds. A step on a page that stops answering altogether is given up with `STEP_TIMEOUT` once it has
taken longer than all of its limits together allow. When the step's target cannot be found on such
a page, the step fails with `TARGET_NOT_FOUND` instead.

A process that a `setup` command leaves in the background is not waited for. Do not rely on it.

## Replacing a value

`type` never replaces what a field holds. To replace it, click the field, select all, delete, then
type. This works for inputs and textareas:

```
{ "id": "name-field", "action": "click", "target": "label=Customer", "label": "Rename the customer" },
{ "id": "name-all", "action": "press", "key": "ControlOrMeta+A" },
{ "id": "name-clear", "action": "press", "key": "Backspace" },
{ "id": "name-new", "action": "type", "target": "label=Customer", "value": "Acme Ltd" }
```

`ControlOrMeta+A` is Meta+A on macOS and Control+A on Linux. A rich text editor may handle these
keys its own way: check the result on the contact sheet.

## Labels and continuations

Label numbers count only the steps that have a `label`.

A step with neither `label` nor `comment` is a continuation. It runs briefly (a 300 ms stop on its
result, plus any `hold`) and keeps the label and caption of the step before it in the same section.
Leave both off helper steps such as `press` `Enter` after typing. A continuation that opens a
section has nothing to keep and plays with an empty band, so give the first step of every section a
`label`.

A `press` or `wait` continuation without a `target` also keeps the zoom of the step before it,
unless it loads a new page. A `scroll` by pixels moves the page, so the zoom returns to the whole page.

A step with text stays on its result long enough to read it: 800 ms plus 300 ms per word of `label`
and `comment`, at least 1200 ms, plus `hold`.

A step with a `comment` and no `label` shows the caption without a label.

## Waiting

After each step the scripts wait until no request is in flight and the page has not changed for
300 ms, but no longer than `settle.timeoutMs`. Pages that poll or animate all the time never go
quiet. `rehearse` counts these in `settleTimeouts`. When the limit is above 1500 and at least half of
the steps (two or more) reached it, it returns a `hint` to set `"settle": {"timeoutMs": 1500}`.

## Hiding elements

`hide` takes CSS selectors, for example a framework's dev badge or dev-only text:

```
"hide": ["nextjs-portal", ".dev-banner"]
```

It applies in `rehearse` and `record`. An invalid selector fails with `STEPFILE_INVALID`. A selector
that matched nothing is listed in `hideUnmatched` and `render` raises `HIDE_UNMATCHED`.

Limits:

- It sets `visibility: hidden`, so the element's space stays.
- It does not reach inside shadow roots.
- A page style marked `!important`, or a `::before` or `::after` with its own `visibility`, can
  defeat it.

Look at the contact sheet to confirm that the element is gone.

## Stills

`record <file> --stills` takes one screenshot per step instead of filming video. It performs every
step, like a normal `record`, and `render` then builds the video from the pictures: the cursor jumps
from target to target and typed text appears at once. It first deletes the earlier recording of this video, `raw.mp4`
included.

## What needs a new filming

`render` alone picks up changes to `title`, section titles, `label`, `comment`, `zoom`, `highlight`,
`hold` and `theme`. It refuses with `TIMELINE_MISMATCH` when step ids, order, `action`, `target`,
`url`, `value`, `key`, `x`, `y`, `ms`, `hide`, `settle`, `viewport`, `baseUrl`, `setup` or `auth`
changed since filming.

`record` wants a passing `rehearse` of the file as it is now, after any edit at all.

A change to the app itself, or to what is in the session file, is not detected by `render`: rehearse
and record again.
