# The transcriber's time is outside the flow's wall budget, and the media get a flow of their own

Date: 2027-01-02 · Status: Agent-decided (engineer, issue #286, PR #304 review round 1)

**Decision.**

- **A flow of its own.** The `speech-check` and `media-frames` steps are no longer s10 and s11 of the initial-state flow. They are s1 and s2 of a flow of their own, `initial-state-media` (scenario initial-state, the same rules), on a fresh page. This is the same in the reference planner, discovery and `any-view` v13. The initial-state flow is as it was before #286, and the frames step no longer waits behind nine other steps.
- **One transcription at a time.** `transcribe` (capture `speech-run.ts`) queues its runs of ffmpeg and whisper-cli, so one file runs at a time in the process, whatever number of pages run at once. A run's own timeouts (30 s for ffmpeg, 300 s for whisper-cli) count from its start, not from when it was queued.
- **The wall budget doesn't count the transcriber.** The speech-check step reports the time it waited for and ran the transcriber (`Observed.offlineMs`). The executor moves the flow's start on by that much before it checks `maxWallMs`, and the step's trace says how many ms it left out. `kb/guards/budgets/v1.yaml` is unchanged: 120 s for each flow, now counting only the browser's time.

**Why.** The reviewer measured on this image (4 cores, large-v3-turbo q5_0) that whisper-cli takes 37 s on a 5 s clip (mostly loading the model) and 54 s on 60 s of speech, alone. With two pages at once, fx-86's speech step took 128.5 s, past the flow's 120 s, so the frames were never sampled and 1.2.2 stayed Suspected. The probe's caps allow 3 elements of 60 s each, which is about 160 s of whisper-cli alone. With the harness's 4 pages at once, the 4 cores do the same work for every page, so a page can wait about 10 minutes for its transcripts. No wall budget for one flow both fits that and still stops a stuck browser flow soon.

- A larger budget for a media flow would need a v2 of the budgets guard sized for the worst case (3 × 330 s plus the queue). That would let every browser step of the flow run that long too.
- Loading the model once per run (whisper-server) would save about 20 s a file. It is a new program to run and keep alive, and 4 pages at once would still queue past 120 s.
- The transcriber already has caps of its own: at most 3 elements, the first 60 s of each, and a timeout on each program. So its time is bounded without the flow's budget. The budget still bounds everything the flow does in the browser, including playing the media.

Running one file at a time doesn't make the total slower: whisper-cli uses every core, so runs side by side only slow each other. It keeps each run near its time alone, which keeps it inside its own timeout under load.

**Limits.** A page waits for the transcriptions queued before it. The harness's page limit (`--page-limit`, 300 s) counts that wait, so a live run of many spoken pages with `--jobs 4` needs a larger page limit. CI replays the transcripts and runs no transcriber, so its runs are unchanged.
