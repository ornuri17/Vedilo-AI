# The 3.1.1 check reads a language tag by RFC 5646's grammar and its own lists, never by ICU

Date: 2027-01-01 · Status: Agent-decided (pm, issue #293; built by the engineer, PR for #293)

**Decision.** `languageTagStatus(tag)` in `packages/judgment/src/checks/page.ts` sorts a `lang` value (trimmed, any letter case) into one of three results, and `pageLanguage` (rule.page.language v1) judges each:

- **invalid**, a Confirmed failure, like a missing or blank `lang`: not well formed under RFC 5646's grammar (`en_US`, `en-`, `en--US`, a subtag over 8 characters, `x-` alone, a singleton with nothing after it, a repeated variant or extension singleton); a primary language of 4 to 8 letters (`english`), which the grammar only reserves and the registry has none of; a two-letter primary that isn't in the code's list of ISO 639-1 codes (`xx`). The list holds the deprecated codes the registry still has (`iw`, `in`, `ji`, `jw`, `mo`, `sh`).
- **valid**, a pass: the 26 grandfathered tags of RFC 5646 (`i-klingon`, `en-GB-oed`, `zh-min-nan`, ...), and any well-formed tag whose primary is a listed two-letter code (`en-US`, `zh-Hant-TW`, and the extlang forms `zh-yue`, `ar-apc`).
- **unverified**, never a failure: a well-formed tag with a three-letter primary (`apc`, `hne`, `ber`). It passes when the platform's language data (ICU, `Intl.DisplayNames`) names the language, and is otherwise inconclusive. Tags that are valid but name no language are always inconclusive, whatever ICU says: `und`, the private-use range `qaa` to `qtz`, and, added by the engineer on the same ground, `mul`, `mis`, `zxx` and a tag of private use only (`x-klingon`). Whether such a page meets 3.1.1 is a person's call.

`isValidLanguageTag` stays exported for the 3.1.2 check and is `languageTagStatus(tag) !== "invalid"`.

**Why.** The old test took "well formed" to mean "`Intl.getCanonicalLocales` accepts it" and "a language" to mean "ICU has an English name for it". Both are narrower than BCP 47: ICU throws on extlang and grandfathered tags and has no name for registered languages such as `apc` or `sgn`, so a page that meets 3.1.1 got a Confirmed failure, which the core invariant forbids. The verdict also hung on the Node build's ICU data. With the grammar and two short static lists, every Confirmed verdict is the same on every machine. ICU can only move a tag the lists don't know from inconclusive to pass. A unit test asserts that every two-letter code ICU names is in the list, so a list that falls behind shows up as a failing test, not as a wrong verdict.
