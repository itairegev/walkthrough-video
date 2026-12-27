# Themes

A theme is one CSS file of custom properties in `assets/themes/` in this skill's folder. It sets
colours, font and corner radius. It does not change the layout: the app window sits in a 1920x900
area, with the step label and caption in a band below it.

Only `default` ships.

## Make one

1. Copy `assets/themes/default.css` to `assets/themes/<name>.css`. Use lowercase letters, digits and
   hyphens in the name.
2. Change the values.
3. Set `"theme": "<name>"` in the step file, or pass the flag:

```sh
node scripts/cli.mjs render <file> --theme <name>
```

A theme change needs only `render`. The flag wins over the step file.

The file lives in the skill's folder, not in the project, so reinstalling or updating the skill may
remove it. Keep a copy in the project if it matters.

## Properties

| Property | Used for |
|---|---|
| --wt-font | All text. Name fonts installed on the machine that renders. |
| --wt-stage | Background behind the app, the caption and the cards (a colour or gradient). |
| --wt-text | Caption and card text. |
| --wt-muted | The section count on section cards. |
| --wt-accent | Highlight box, step number, click ripple, card rule. |
| --wt-label-background | Step label background. |
| --wt-label-text | Step label text. |
| --wt-window-radius | Corners of the app window. |
| --wt-highlight-radius | Corners of the highlight box. |

Right-to-left text such as Hebrew lays out right to left by itself. `doctor` checks that Latin and
Hebrew fonts are present.
