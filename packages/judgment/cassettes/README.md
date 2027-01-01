# Cassettes

Recorded model answers, `<rule id>/<key>.json` (decision 0010). CI and `npm run fixtures:run` replay them; nothing here is written by hand. Record with `npm run judge:record -w @vedilo/judgment` on a machine where `claude` is logged in. The first recorded answer for a key is kept. To change an answer, change the prompt version or the question builder, which changes the key, and record again.

`rule.forms.error-suggestion/` holds the 3.3.3 answers (decision 0012). A test checks each file's key against its own request. `npm run fixtures:run` fails on any answer the fixtures need that is missing or stale here, naming the fixture, rule and key, and lists them in `run-meta.json` (decision #239).

`rule.labels.descriptive/` holds the 2.4.6 answers (decision 0013), one per view with new names.

`rule.timing.page-timer/` holds the 2.2.1 answers (decision #103, issue #180), one per dialog the clock probe stopped at on a fixture (fx-56 to fx-58).

`rule.forms.error-prevention/` holds the 3.3.4 answers (decision #104, issue #181), one per tagged view a fixture asks about (fx-59 and fx-60).
