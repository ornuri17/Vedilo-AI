# The 2.3.1 reason states the probe's lengths, not the measured window

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #241, PR for #241). Builds on decision 173-flash-rule.

**Decision.** `rule.flash.three-flashes` writes what was recorded in the flash-record probe's own lengths, not in the window and frame count it measured:

- a still view: "nothing on screen changed in the 0.5 s after the first frame of recording the view" (`FLASH_RECORD_STILL_MS`);
- a view that sent no frame at all: "no frame of the view came in 10 s of recording" (`FLASH_RECORD_MAX_MS`);
- anything else, which records to the limit: "recorded the view for 10 s" (`FLASH_RECORD_MAX_MS`), with no frame count.

The measured `windowMs` and `frames` stay on the probe result, where results files don't carry them. The rest of the text (counts, areas, the peak's time) is unchanged.

**Why.** The window was `Date.now()` from the screencast's start to its stop: the time to the first frame plus the still wait, or the 10 s limit plus however late the timers fired. On a busy machine a first frame later than about 50 ms rounded 0.5 s up to 0.6 s, so two runs of fx-01 wrote different `results.json` files, and `fixtures/harness/test/cli.browser.test.ts` failed only sometimes (main after #226, PR #225 on 501a651). The frame count of a moving view varies the same way. The card offered two ways: a fixed figure, or the measurement moved out of the text. A fixed figure does both: the reader still learns what was watched and for how long, and it is the length the probe was built to wait. The figure is a fact of the probe, not of the run: a still verdict means no change came in `STILL_MS` after the first frame, whatever the first frame's delay, and the limit means the recording ran until `MAX_MS`.

The text uses the probe's default lengths. Every product path (plans, `audit`, site runs, the fixture harness) records with them. Only the capture package's own browser tests pass a shorter `maxMs`, and they don't read the reason.

**Checked.** A unit test in `packages/judgment/test/flash.test.ts` judges six kinds of recording (still, still with two frames, no frame, clean, flashing apart, flashing together) over windows from 501 ms to 10.6 s and frame counts from 1 to 601. Each gives one text. On the old code the still case gave 7 different texts. The benchmark's `scorecard.json`, results files and `targets.json` don't hold the text, so they are unchanged.
