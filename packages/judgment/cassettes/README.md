# Cassettes

Recorded model answers, `<rule id>/<key>.json` (decision 0010). CI and `npm run fixtures:run` replay them; nothing here is written by hand. Record with `npm run judge:record -w @ally-ai/judgment` on a machine where `claude` is logged in. The first recorded answer for a key is kept. To change an answer, change the prompt version or the question builder, which changes the key, and record again.
