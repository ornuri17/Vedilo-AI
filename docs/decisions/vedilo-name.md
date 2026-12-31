# The product is called Vedilo, in the code too

Date: 2026-12-31 · Status: Or-decided (Or, 31 December 2026: "Keep Vedilo", and "We want to fix this" on the code, docs and demo that still said Ally AI)

**Decision.**

- **In text it is Vedilo.** The repository is `ornuri17/Vedilo-AI`.
- **In code:** packages are `@vedilo/…`, the command is `npm run vedilo`, the environment variables start with `VEDILO_`, report folders are `vedilo-report/`, the criteria list says `vediloCan`, and the crawler calls itself `Vedilo` in robots.txt.
- **Format labels keep their old name,** like `ally-ai.report/v1` in saved files. So do the browser's saved judgments on the review page (`ally-ai.adjudication/`).
- **`rename-to-vedilo.mjs` does the whole change.** A branch from before it first takes main as it was just before the rename, then runs the script, then marks the rename as merged (`git merge -X ours` for that one commit, whose content the script just wrote), and only then takes the rest of main. A plain merge conflicts wherever the branch is behind main or edited a line with the name in it. The commands are at the top of the file. Delete it once no open branch is older than this change.

**Why.** A format label names a file's shape, not the product. Main's scorecard, every recorded model answer and every report someone kept hold the old one, and a pull request is scored against main's scorecard. Changing the labels would make all of them unreadable, for a word that nobody sees.

**What changes for a workflow that uses the action.** The inputs have the same names. The default report folder is `vedilo-report`, so the first comparison after the change finds no base report and says "No baseline yet".
