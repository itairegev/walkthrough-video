# Capture spike: screenshot loop or screencast

Question: which Chromium call films the page sharply enough to zoom, at 24 or more frames per second while typing?

**Decision: `Page.startScreencast`, JPEG quality 92, `everyNthFrame: 1`.** It meets both parts of the criterion. The screenshot loop is just as sharp but stalls when a page loads.

Measured on 2026-12-27 on a 10-core Mac (other work running, load average 4 to 6) with headless Chromium, by filming `create-invoice.json` at 1440x900 and `deviceScaleFactor: 2`. All frames below are 2880x1800.

| | Screenshot loop, PNG | Screenshot loop, JPEG 92 | Screencast, JPEG 92 |
|---|---|---|---|
| Frames per second typing in the sample form | 26 to 30 | 28 | 15.1 (see below) |
| Same, with a spinner also moving | 28.7 | 16.2 | **59.9** |
| Longest gap, typing with a spinner | 57 ms | 37 ms | 17 ms |
| Frames per second, constant motion | 20 to 30 | 20 | 60 |
| Frames per second during `save` (full page load) | 28 to 30 | 6 to 28 | 2.7 (see below) |
| Captures that never returned, per filming | 1 | 1 to 2 | 0 |
| 12 px text in the central 50 percent | sharp | sharp | sharp |

## Reading the numbers

- The screencast sends a frame only when the page paints. At 60 ms per character the form changes about 16 times a second, so 15.1 means no visible change was missed, not that the rate is limited. With something moving on every refresh during typing, it delivers 60. A page that is not changing needs no new frames; the recorder repeats the last one to keep a constant 30 fps.
- The same holds for `save`: the new page is painted in one go, then nothing changes while the step settles.
- In the screenshot loop, a capture that meets a page load can stay unanswered for good. The spike gave up on it after 1.5 seconds, and the footage is frozen for that time.
- Screencast frames carry their paint time. A style change made in the page was stamped 6 to 19 ms later, less than one frame at 30 fps. Frames kept arriving after a load on another origin.

## Pixel density

With `deviceScaleFactor: 2` alone, both calls return 1440x900 frames. Starting Chromium with `--force-device-scale-factor=2` makes both return true 2880x1800 frames, so `launch` passes it.

## Evidence

The central 50 percent of a filmed frame, one image pixel per footage pixel (the 2x zoom case). Table headers and status badges in the sample app are 12 px; the badges are in view here. Both are crisp, and I could not tell them apart in sharpness.

Screencast (chosen):

![Screencast frame](capture-spike/screencast.jpg)

Screenshot loop, PNG:

![Screenshot loop frame](capture-spike/screenshot-loop.jpg)
