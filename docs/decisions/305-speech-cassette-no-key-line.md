# A transcript cassette doesn't repeat its key

Date: 2027-01-02 · Status: Agent-decided (pm, issue #305; built by engineer, PR for #305)

**Decision.** A transcript cassette in `packages/capture/speech-cassettes/<key>.json` holds no `key` field. It is found by its file name, and `SpeechCassetteStore.path()` checks that the name is a sha-256 hex digest. The format is `vedilo.speech-cassette/v2`, so a v1 file, which had the key line, is refused with the "wrong format" error and never half-read. A test in `packages/capture/test/speech.test.ts` reads a written file and checks that no line has the word `key`, and no line has `token`, `secret`, `password` or `key` next to a hex run of 32 or more characters.

**Why.** agentd's pre-push hook refuses an added line with `key` next to a long hex run, and its one exception for such a line covers only the judgment cassettes. So the v1 line `"key": "<64 hex>"` made every recorded transcript unpushable (found on #286, PR 304). The hook is a protected file baked into the runtime image, while the cassette format is ours and no cassette was committed yet. The file name already carries the key, so dropping the line loses nothing. Bumping the format changes every key, since the format is in the key's hash, which costs nothing while none is recorded.
