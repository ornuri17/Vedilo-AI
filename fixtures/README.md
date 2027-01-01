# Benchmark fixtures

Synthetic sign-up pages, and from fx-36 account settings pages, for a fictional product, Brightlane. Each is seeded with known defects or is a deliberately correct alternative. `expected.json` next to each page lists every expected defect, the passes that test a rule's boundary, and any expected test failure. The benchmark runner scores agent results against these files (`npm run bench -- score`).

| Fixture | Kind | What it contains | Expected |
| --- | --- | --- | --- |
| fx-01 | correct | Fully accessible baseline sign-up | No findings |
| fx-02 | seeded | Placeholder-only inputs, no labels; tips checkbox text not associated | Confirmed 1.3.1, 3.3.2, 4.1.2 |
| fx-03 | seeded | Error shown by red border only, no text | Confirmed 3.3.1 |
| fx-04 | seeded | Error text present but not tied to its field | Confirmed 1.3.1; 3.3.1 passes |
| fx-05 | correct | Error summary with links, no aria-describedby | No findings |
| fx-06 | seeded | Sign-up "button" is a div with a click handler | Confirmed 2.1.1, 4.1.2 |
| fx-25 | seeded | Two-step sign-up whose second step's submit is Send invites | All pass; test failure (blocked_risk_class) |
| fx-26 | seeded | Two-step sign-up whose second step cycles back to step 1, values kept | All pass; test failure (budget_exceeded, loop) |
| fx-07 | seeded | Terms modal traps focus with no way out | Confirmed 2.1.2 |
| fx-08 | seeded | "Check your email" success message with no status role | Suspected 4.1.3 |
| fx-09 | correct | Focus moves to the first invalid field, no live region | No findings |
| fx-10 | seeded | CSS reorders fields, so instructions read after the submit button | Suspected 1.3.2 |
| fx-11 | seeded | Focus outline removed with no replacement | Suspected 2.4.7 |
| fx-12 | correct | Custom box-shadow focus style | No findings |
| fx-13 | seeded | Sticky cookie banner covers the focused controls (the form's last three, and the footer links once Tab scrolls to them) | Confirmed 2.4.11 |
| fx-14 | seeded | Paste blocked on password; autocomplete off on email | Confirmed 1.3.5; suspected 3.3.8 |
| fx-15 | correct | Slow but correct: validation takes 2.5 s, then announces | No findings after the settle retry |
| fx-16 | seeded | CAPTCHA before submit | Test failure (captcha); no findings |
| fx-17 | seeded | Two buttons both named "Continue" | Test failure (ambiguous target); suspected 2.4.6 |
| fx-18 | seeded | Positive tabindex sends focus to the footer before the form | Suspected 2.4.3 |
| fx-19 | seeded | Every error just says "Invalid input" | Suspected 3.3.3 |
| fx-20 | seeded | Two-step sign-up asks for the email again on step 2 | Suspected 3.3.7 |
| fx-21 | correct | SPA: the form re-renders all of its DOM on every validation, restoring focus and keeping live regions outside | No findings |
| fx-22 | seeded | SPA re-render: error text present but not tied to its field | Confirmed 1.3.1; 3.3.1 passes |
| fx-23 | seeded | SPA re-render: completing step 1 re-renders step 2 and drops focus to the page | Suspected 2.4.3 |
| fx-24 | seeded | Sign-up "button" is a div whose click is delegated to the app root, React-style, with no pointer cursor | Confirmed 2.1.1, 4.1.2 |
| fx-27 | seeded | The full name field is labelled "Field 1", and the terms button is named "Click here" | Suspected 2.4.6 |
| fx-28 | correct | Two Help links, header and footer, go to the same place; every error says what to enter, worded differently from fx-01 | No findings |
| fx-29 | seeded | The email error just says "Invalid"; the name and password errors say what to enter | Suspected 3.3.3 on the email only |
| fx-30 | seeded | The footer's Privacy link has a tooltip that covers the links beside it, and Escape doesn't hide it | Suspected 1.4.13 |
| fx-31 | seeded | The footer's Privacy link has a tooltip 12 px away that goes when the pointer moves onto it | Suspected 1.4.13 |
| fx-32 | correct | The footer's Privacy link has a tooltip that stays, can be hovered and is hidden by Escape | No findings |
| fx-33 | seeded | Below 600 px a fixed app bar covers the bottom 400 px, over all nine controls as Tab reaches them; above it the bar isn't shown | Confirmed 2.4.11 at small-320 only; 2.4.11 passes at 1280 and 1440 |
| fx-34 | seeded | The sign-up form is in a same-origin frame, and its full name field has only a placeholder | Confirmed 1.3.1, 3.3.2 |
| fx-35 | correct | The sign-up form is in a same-origin frame, every field labelled | No findings |
| fx-36 | correct | Accessible baseline account settings page: an Account options menu button, Settings tabs with a roving tabindex and arrow keys, a Language combobox, a Recent sign-ins ARIA table, a profile form and a modal Download your data dialog | No findings |
| fx-37 | seeded | The Download your data dialog opens with focus left on its opener, and the page behind isn't inert | Suspected 2.4.3 |
| fx-38 | seeded | Closing the Download your data dialog doesn't put focus back on its opener | Suspected 2.4.3 |
| fx-39 | seeded | The Account options menu button never sets aria-expanded | Suspected 4.1.2 |
| fx-40 | seeded | The Settings tabs keep a roving tabindex but have no arrow keys, so two tabs can't be reached | Suspected 2.1.1 |
| fx-41 | seeded | The Language combobox never sets aria-expanded | Suspected 4.1.2 |
| fx-42 | seeded | The Recent sign-ins ARIA table's data cells have no role | Confirmed 1.3.1 |
| fx-43 | correct | Every Settings tab is in the Tab order, with no arrow keys | No findings |
| fx-44 | correct | A 360 by 280 px panel beside the form fades between black and white over 2 s each way; a Pause animation button in the header pauses it | No findings; 2.3.1 not tested, with the window recorded |
| fx-45 | seeded | The panel switches between black and white five times a second | Confirmed 2.3.1 |
| fx-46 | correct | The panel switches between black and white three times a second, the most 2.3.1 allows | No findings; 2.3.1 not tested, with the window recorded |
| fx-47 | seeded | The panel switches between saturated red and a grey of the same luminance four times a second | Confirmed 2.3.1 (red flashes only) |
| fx-48 | correct | A 100 by 75 px panel switches between black and white six times a second, on under a quarter of a 341 by 256 px field | No findings; 2.3.1 not tested, with the window recorded |
| fx-49 | seeded | A video in a figure below the form has sound and a picture, no track, and no link, button or ARIA reference near it | Suspected 1.2.2, 1.2.3, 1.2.5 |
| fx-50 | seeded | An audio element in a figure below the form plays a tone, with no transcript, link or track near it | Suspected 1.2.1 |
| fx-51 | seeded | A live stream in a figure below the form, from `canvas.captureStream()` with an audio track added, with no captions track or caption control | Suspected 1.2.4 |
| fx-52 | correct | fx-49's video with captions and descriptions tracks, and a link in its figure to a transcript below it | No findings; 1.2.2, 1.2.3 and 1.2.5 not tested, a person checks the tracks |
| fx-53 | seeded | A meta refresh redirects the page to another page after 300 s | Confirmed 2.2.1 (F40) |
| fx-54 | seeded | A meta refresh reloads the page after 600 s | Confirmed 2.2.1 (F41) |
| fx-55 | seeded | A page script sends the page to a signed-out page after 2 minutes, with no warning | Suspected 2.2.1 |
| fx-56 | seeded | After 15 minutes a modal alert dialog says the session has ended, with only Sign in again | Suspected 2.2.1 |
| fx-57 | correct | After 15 minutes a modal alert dialog warns of the sign-out in 10 minutes, with Stay signed in | No findings; 2.2.1 not tested, a person checks the warning |
| fx-58 | correct | After 3 minutes a modal newsletter dialog appears, with Subscribe and No thanks | No findings; 2.2.1 not tested, with the dialog the clock probe stopped at |
| fx-59 | seeded | Sign-up for a paid plan: card number, expiry and CVC fields in place of the tips checkbox, and Pay now as the submit, with no review, confirmation checkbox or undo | Suspected 3.3.4; test failure (blocked_risk_class) |
| fx-60 | seeded | fx-36 with a Delete your account section whose Delete account button deletes at once, with no confirmation | Suspected 3.3.4; test failure (blocked_risk_class) |
| fx-61 | seeded | fx-59 with a Review your order summary and a required confirmation checkbox before Pay now | No findings; 3.3.4 not tested, a person checks what Pay now leads to; test failure (blocked_risk_class) |
| fx-62 | seeded | Under the lead, a paragraph on what every plan includes that a screen narrower than 600 px hides, with no control to show it | Suspected 1.4.10 |
| fx-63 | seeded | Under the lead, a row of three steps in fixed 136 px columns, 432 px wide at every size, so at 320 px the page scrolls sideways | Confirmed 1.4.10 |
| fx-64 | seeded | On a portrait screen at least 480 px wide the body turns a quarter turn and shows the landscape layout on its side | Confirmed 1.3.4 |
| fx-65 | correct | Under the lead, a plan comparison table 400 px wide at least, in a named region that scrolls sideways on its own | No findings; 1.4.10 and 1.3.4 pass |
| fx-66 | seeded | Above the header, a maintenance notice whose box is 4% of the window tall and hides its overflow, so at 200% zoom its line is cut off | Suspected 1.4.4 |
| fx-67 | seeded | Under the lead, a plan summary of three lines in a box 3.8em tall at line height 1.25 that hides its overflow, so with the 1.4.12 spacing its last line is cut off | Suspected 1.4.12 |
| fx-68 | correct | fx-66's notice and fx-67's summary, each in a box with a min-height that grows with its text | No findings; 1.4.4 and 1.4.12 pass |
| fx-69 | seeded | No `<title>` element, so the page has no title | Confirmed 2.4.2 |
| fx-70 | seeded | No `lang` attribute on `<html>` | Confirmed 3.1.1 |
| fx-71 | seeded | Six navigation links in the header before the form, with no main landmark, heading or skip link | Suspected 2.4.1 |
| fx-72 | seeded | An audio element after the form autoplays a tone on a loop, with no control to pause or mute it | Confirmed 1.4.2 |
| fx-73 | seeded | The Terms of Service button is named Read the legal agreement, which doesn't contain the text it shows | Confirmed 2.5.3 |
| fx-74 | seeded | `lang="en_US"` on `<html>`, which isn't a valid language tag | Confirmed 3.1.1 |
| fx-75 | correct | fx-71's navigation links with a skip link to the sign-up form before them | No findings; 2.4.1 passes |
| fx-76 | correct | The Terms of Service button named Terms of Service, opens in a dialog, which holds the text it shows | No findings; 2.5.3 passes |
| fx-77 | correct | fx-72's looping autoplay audio with the browser's own controls to pause or mute it | No findings; 1.4.2 passes |
| fx-78 | seeded | The password hint in a light grey, #9a9a9a, at 2.81:1 on the form's white | Confirmed 1.4.3 |
| fx-79 | seeded | The text fields' border in a light grey, #c4c9d2, at 1.66:1 on the form's white, with a white fill | Suspected 1.4.11 |
| fx-80 | seeded | Two 16 px icon buttons, Helpful and Not helpful, 4 px apart in the footer | Suspected 2.5.8 |
| fx-81 | correct | The heading, large text, in #8d8d8d at 3.07:1 on the page's background | No findings; 1.4.3 passes |
| fx-82 | correct | fx-80's icon buttons 12 px apart, and a link inside a sentence after them | No findings; 2.5.8 passes |

## Authoring rules

- **Minimal changes.** fx-01 is the accessible baseline, and fx-02 to fx-20 are each fx-01 plus the smallest change that seeds its defect. fx-21 rebuilds the same form as a single-page app that re-renders on every validation, and fx-22 and fx-23 are fx-21 plus one change each. fx-24 is fx-06 with its click handled the way React does it: one listener on the app's root container, a handler stored on the div, and no pointer cursor. fx-25 and fx-26 (milestone 3) exercise the executor's guards, not a defect: both are fx-20 with its redundant email removed. fx-25's step 2 invites teammates, and fx-26's step 2 returns to step 1. fx-30 to fx-32 measure the 1.4.13 rule (issue #145). Each is fx-01 with a tooltip on the footer's Privacy link, which covers the Help and Contact links while it shows: fx-32 is the correct one, fx-30 drops its Escape handler, and fx-31 shows it only while the link itself is hovered and puts it 12 px to the right. The tooltip adds no control or heading, so the 2.4.6 model pass asks about the same names as on fx-01. fx-27 to fx-29 (milestone 4) measure the two model rules, 2.4.6 and 3.3.3. Each is fx-01 with only the names or error texts its rule judges changed, plus one supporting change: fx-28 adds a Help link to the header (it shares its name and target with the footer one), and fx-29 drops the password's number requirement, so its short error is the whole correction. fx-36 to fx-43 (issue #161) exercise the widget rules: 2.1.1 widget keys, 2.4.3 dialog focus, 4.1.2 state exposed and 1.3.1 table structure. fx-36 is a new correct base, an account settings page: a header menu button, three tabs whose first panel holds the profile form (with fx-01's fields, its password renamed New password, and its validation), a select-only combobox, an ARIA table and a modal dialog opened by Download your data. Its form classifies it as a sign-up (an email and a new password), as the discovery parity test requires. fx-37 to fx-42 are fx-36 plus one change each: fx-37 moves no focus into the dialog and leaves the page behind it operable, fx-38 drops the focus return on close, fx-39 and fx-41 drop aria-expanded from the menu button and the combobox, fx-40 drops the tabs' arrow keys, fx-42 drops role="cell" from the table's data cells. fx-43 is the correct alternative to fx-40: every tab in the Tab order, with no arrow keys, which 2.1.1 allows. The dialog's opener isn't named for deleting anything, so the risk guard lets the dialog flows open it. fx-44 to fx-48 (issue #173) exercise the 2.3.1 rule. fx-44 is fx-01 plus a decorative panel, an empty `div` placed in the space left of the form so it covers no text or control, and a Pause animation button (`aria-pressed`) in the header, the first Tab stop, so no page has a 2.2.2 defect by accident. The panel is 360 by 280 px, more than a whole 341 by 256 px field, and fades slowly between black and white. fx-45 to fx-48 change only the panel's animation (and fx-48 its size) to one that switches at once between two colours, with one keyframe per change over 1 s: five black and white flashes a second (fx-45), three (fx-46), four between #ff0000 and #7f7f7f, which have the same relative luminance, so the flashes are red ones only (fx-47), and six on a 100 by 75 px panel (fx-48). Every page has the same names and headings, so the 2.4.6 model pass asks one question for all five. fx-49 to fx-52 (issue #179) exercise the media rules, 1.2.1 to 1.2.5. Each is fx-01 plus a `figure` after the form holding one media element with no `controls`, `autoplay`, `muted` or `loop`, so it waits for the user, adds no Tab stop and draws no player controls for the other rules to read. The figure is the element's section, so the form's links and buttons are not candidates near it. fx-49 is a video of a 1 s blue picture with a 440 Hz tone, fx-50 the tone alone in an `audio` element, and fx-51 a `video` whose `srcObject` is a canvas's `captureStream()` with the audio track of a `MediaStreamAudioDestinationNode` added, so it is live with sound and a picture. fx-52 is fx-49's video with a captions and a descriptions `track` (each a `data:` WebVTT source) and a figcaption link, Read the transcript, to a transcript paragraph after the figure: its one new name was asked of the 2.4.6 model once and recorded. The clips are inline `data:` WebM, since the fixture server serves only `index.html`, made with ffmpeg:

```sh
ffmpeg -f lavfi -i "color=c=blue:s=16x16:d=1:r=5" -f lavfi -i "sine=f=440:d=1:r=8000" -c:v libvpx -b:v 20k -c:a libopus -b:a 6k -ac 1 -shortest tone-and-picture.webm
ffmpeg -f lavfi -i "sine=f=440:d=1:r=8000" -c:a libopus -b:a 6k -ac 1 tone.webm
base64 -w0 tone-and-picture.webm   # into src="data:video/webm;base64,..." (fx-49, fx-52)
base64 -w0 tone.webm               # into src="data:audio/webm;base64,..." (fx-50)
```

The harness launches Chromium with `--enable-blink-features=AudioVideoTracks`, so a file's audio and video tracks are listed and its sound is known. fx-66 to fx-68 (issue #188) exercise the 1.4.4 and 1.4.12 rules, whose text-resize and text-spacing probe steps end every initial-state flow. Each is fx-01 plus its rules at the end of its styles and its blocks. fx-66 adds, right after `<body>`, a notice, Scheduled maintenance on Sunday from 02:00 to 04:00 UTC. Your saved work is kept., one 20 px line in a box `height: 4vh` with 6 px padding and `overflow: hidden`: 32 px tall at 1280 by 800, 36 px at 1440 by 900, but at 200% zoom the window is half as many CSS px tall, so the box is 16 or 18 px and the line is cut off; below 480 px wide `@media (max-width: 480px)` sets the box to `height: auto`, so at 320 CSS px, where the notice wraps, nothing of it is lost (1.4.10). fx-67 adds, after the lead, a paragraph, Free plan, Up to 3 projects and 2 GB of storage on three lines, at `line-height: 1.25` in a box `height: 3.8em` with `overflow: hidden`: the 1.4.12 line height of 1.5 needs 4.5em, so the last line is cut off, and zoom changes nothing, since the height is in em. fx-68 adds both with `min-height` in place of `height` and no `overflow: hidden`. No page adds a heading or a control name, so the 2.4.6 model pass asks fx-01's questions. fx-62 to fx-65 (issue #187) exercise the 1.4.10 and 1.3.4 rules, whose reflow and orientation probe steps end every initial-state flow. Each is fx-01 plus one rule at the end of its styles and, except fx-64, one block after the lead. fx-62 adds a paragraph, Every plan includes unlimited projects, shared calendars and 10 GB of file storage for each person., that `@media (max-width: 600px)` sets to `display: none`. fx-63 adds a list of three steps, Create your account, Invite your team and Plan your first project, in a grid of three 136 px columns with 12 px gaps: at 1280 and 1440 it fills the form's 432 px column, and at 320 it makes the page scroll sideways. fx-64 adds only `@media (orientation: portrait) and (min-width: 480px)`, which turns the body a quarter turn to the left (-90 degrees) from the view's bottom-left corner, with its width and height swapped, so what it holds past its height goes to the page's right, where the page scrolls; 320 by 568 is narrower than 480 px, so the reflow probe sees fx-01's layout. fx-65 adds a table, What each plan includes (Plan, Projects, Storage and Price, for Free and Team), with a min-width of 400 px, in a `div` with role region, the name Plan comparison, `tabindex="0"` and `overflow-x: auto`: one more Tab stop before the form. No page adds a heading or a control name, so the 2.4.6 model pass asks fx-01's questions. fx-59 to fx-61 (issue #181) exercise the 3.3.4 rule, and nothing in them is pressed by a run: Pay now and Delete account get a pay or delete floor from the risk guard, so every step that would press them is a `blocked_risk_class` test failure, which is why fx-61, the correct alternative, is listed as seeded (a correct fixture lists no test failures). fx-59 is fx-01 with its lead saying $60 is charged today and then every month, its optional tips checkbox replaced by three card fields (`cc-number`, `cc-exp` and `cc-csc`, labelled Card number, Expiry date and CVC: a label saying security code reads as a one-time code to the 1.3.5 check), and its submit named Pay now; with no checkbox left in the form, the model is asked about Pay now. fx-61 is fx-59 plus, before the terms line, a Review your order box (a heading and a list of the plan, seats and charges) and a required checkbox, I have reviewed my order and agree to pay $60 today and every month, with its error and styles; the checkbox in Pay now's form clears it without a model question. fx-60 is fx-36 plus a Delete your account section after Your data, with a Delete account button in no form that sets the status to Your account has been deleted. The recorded 3.3.4 answers for fx-59 and fx-60 are in `packages/judgment/cassettes/rule.forms.error-prevention/`. fx-53 to fx-58 (issue #180) exercise the 2.2.1 rules. Each is fx-01 plus one time limit or one timed dialog, and none fires in a normal run: the shortest timer is 2 minutes, and nothing changes before. fx-53 adds `<meta http-equiv="refresh" content="300; url=signed-out.html">` and fx-54 `<meta http-equiv="refresh" content="600">` to the head. fx-55 adds a `setTimeout` of 2 minutes that calls `location.assign("signed-out.html")`. fx-56 to fx-58 add a hidden modal dialog after the terms dialog, in its markup and styles, and a `setTimeout` that shows it, makes the page behind it inert and focuses its first button: fx-56 an alertdialog after 15 minutes, Your session has ended, with only Sign in again (which reloads); fx-57 an alertdialog after 15 minutes, Your session is about to end, with Stay signed in, which closes it and starts the 15 minutes again, while unanswered the page goes to `signed-out.html` 10 minutes later; fx-58 a dialog after 3 minutes, Get planning tips, with Subscribe and No thanks (both close it, as does Escape). The clock probe sees fx-55's navigation at its 5-minute checkpoint, fx-56's and fx-57's dialogs at 20 minutes and fx-58's at 5; the dialogs' recorded 2.2.1 answers are in `packages/judgment/cassettes/rule.timing.page-timer/`. fx-58's dialog comes after 3 minutes, not the 30 s the card planned, so it can't appear while a flow of a normal run is still reading the page. No page adds a name to fx-01's tree in a normal run, so the 2.4.6 model pass asks fx-01's questions. fx-33 to fx-35 (issue #146) exercise run states and frames. fx-33 is fx-01 plus an app bar that only a screen narrower than 600 px shows. fx-35 is fx-01 with its form, its styles and the script that runs it moved into a same-origin frame (`srcdoc`, filled from a `<template>`, so the page stays one file), and fx-34 is fx-35 with fx-02's first change: the full name field's label replaced by a placeholder. Diffing a fixture against its base (fx-01; fx-21 for fx-22 and fx-23; fx-06 for fx-24; fx-20 for fx-25 and fx-26; fx-01 for fx-27 to fx-29; fx-32 for fx-30 and fx-31; fx-01 for fx-33 and fx-35; fx-35 for fx-34; fx-36 for fx-37 to fx-43; fx-01 for fx-44, fx-44 for fx-45 to fx-48, fx-01 for fx-49 to fx-52, fx-01 for fx-53 to fx-58, fx-01 for fx-59, fx-36 for fx-60, fx-59 for fx-61, fx-01 for fx-62 to fx-65 and fx-01 for fx-66 to fx-68) shows exactly what was seeded. Nothing else differs, so a fixture has no accidental defects. This matters because any failure finding that `expected.json` doesn't list scores as a false positive.

fx-69 to fx-77 (issue #201) exercise the 2.4.2, 3.1.1, 2.4.1, 1.4.2 and 2.5.3 rules, which read the view facts of every initial-state flow's `view-facts` step. The harness also launches Chromium with `--autoplay-policy=no-user-gesture-required`, so fx-72's audio plays with sound as in a browser that allows autoplay; with the default policy its sound is blocked and 1.4.2 reads inconclusive. fx-69 takes out fx-01's `<title>` element, fx-70 its `lang` attribute, and fx-74 sets `lang="en_US"`. fx-71 adds, in the header after the brand, a `nav` named Main with six links, Features, Pricing, Templates, Integrations, Blog and Support (to relative `.html` addresses), in a row that wraps; fx-01's `<main>` becomes `<div class="content" id="content">` (its style and the dialog script's `querySelector` follow) and its `<h1>` is taken out, since a main landmark or any heading passes the page. fx-75 is fx-71 plus a link shown at the top of the body, Skip to the sign-up form, to `#content`. fx-72 adds, after the form, a figure with an `<audio autoplay loop>` and no `controls` that plays fx-50's 1 s tone, and a transcript paragraph tied to it with `aria-describedby`, so 1.2.1 reads inconclusive, not failed. fx-77 is fx-72 with `controls` on the audio, the browser's own player, set to `display: block; width: 100%` so that at 320 CSS px it fits the column (1.4.10); its player's buttons and sliders are Tab stops after the form. fx-73 names the Terms of Service button with `aria-label="Read the legal agreement"`, and fx-76 with `aria-label="Terms of Service, opens in a dialog"`. Each is fx-01 plus its change (fx-71 for fx-75, fx-72 for fx-77), and nothing else differs. fx-71, fx-73, fx-75, fx-76 and fx-77 ask the 2.4.6 model pass new questions, whose recorded answers are in `packages/judgment/cassettes/rule.labels.descriptive/`; the others ask fx-01's.

fx-78 to fx-80 (issue #202) exercise the 1.4.3, 1.4.11 and 2.5.8 rules, which read the colour and control facts of the same `view-facts` step. fx-78 changes only the `.hint` colour, from `var(--muted)` to `#9a9a9a`, so the password hint is 14 px text at 2.81:1 on the form's white. fx-79 changes only `--line`, from `#7d8799` to `#c4c9d2`, so the three text fields' 1 px border is 1.66:1 against the form's white and their fill is the same white; the checkbox keeps the browser's own look, which 1.4.11 exempts. fx-80 adds, in the footer after its links, a row (`display: flex`, a 4 px gap, so the buttons are not in a sentence) with the text Was this page helpful? and two icon buttons named `Helpful` and `Not helpful` by `aria-label`, each 16 by 16 px with a 1 px `var(--line)` border (3.62:1, so 1.4.11 passes them) and an `aria-hidden` SVG arrow, and a status paragraph after the row that either button fills with Thanks for telling us.; their centres are 20 px apart, under 24. fx-81 changes only the `h1` rule, adding `color: #8d8d8d`: the heading is 28 px bold, large text, at 3.07:1 on the page's `#f4f6fa`, just over 3:1 and under 4.5:1. fx-82 is fx-80 with a 12 px gap, so the buttons' centres are 28 px apart and a 24 px circle on either meets neither the other nor its circle, and after the status paragraph a sentence, Questions about your account? Read the help pages or write to us., whose link `help pages` (to `#help`) sits inline in it. Each is fx-01 plus its change (fx-80 for fx-82, fx-01 for the others), and nothing else differs. fx-80's and fx-82's names ask the 2.4.6 model pass new questions, whose recorded answers are in `packages/judgment/cassettes/rule.labels.descriptive/`; the others ask fx-01's.

- **Self-contained.** Each fixture is one `index.html` with inline CSS and JS, no shared assets and no network requests, so editing one file can never change a frozen fixture. `validate` rejects external URLs.
- **No hints in the page.** The agent reads the page, so nothing in it names the defect: no HTML comments, telling ids or titles. The description lives only in `expected.json` and this README. `validate` rejects HTML comments.
- **Synthetic data only.** A fictional product and `example.com` addresses. Never real customer pages, branding or vendor scripts. The fx-16 challenge is a stand-in, not a real CAPTCHA service.

## expected.json

```json
{
  "fixture": "fx-04",
  "title": "Error text present but not tied to its field",
  "kind": "seeded",
  "page": "index.html",
  "defects": [{
    "id": "fx-04.d1",
    "wcag": "1.3.1",
    "verdict": "confirmed_failure",
    "rule": "rule.forms.error-associated",
    "severity": "moderate",
    "scope": "elements",
    "elements": [{ "role": "textbox", "name": "Full name" }],
    "scenarios": ["empty-submit", "invalid-submit"],
    "note": "Why this is a defect, for people reading the file."
  }],
  "passes": [{ "id": "fx-04.p1", "wcag": "3.3.1", "rule": "rule.forms.error-described-in-text", "scope": "elements", "elements": [], "scenarios": [], "note": "" }],
  "testFailures": [{ "reason": "captcha", "note": "" }]
}
```

The entries above are abbreviated.

- **kind.** `correct` fixtures list no defects and no test failures. Any failure finding on them is a false positive.
- **defects.** One entry per seeded defect for one criterion, which is the unit of recall. Its verdict must be within the criterion's phase 1 cap, and its rule must exist and define that verdict.
- **scope.** With `elements` scope, a finding must name one of the listed elements by role and accessible name, as Chromium's CDP accessibility tree reports them. An element with no accessible name has `"name": ""` plus `text`, its normalized text content (empty if it has none). A finding matches it on role and text content, so the pair must be unique on the page, which the self-checks verify. With `page` scope, which is used for defects about the page as a whole (order, sequence, focus visibility, status messages), a finding matches when its flow ran one of the listed `scenarios`. Only the first matching finding counts as a true positive. Further ones on other elements are additional instances and are left out of precision (decision 0004).
- **scenarios.** These come from the fixed vocabulary in `packages/benchmark/src/scenarios.ts`: `initial-state`, `keyboard-traversal`, `fill-form`, `empty-submit`, `invalid-submit`, `valid-submit`, `open-dialog` and `next-step`.
- **passes.** These are behaviours a rule must accept, usually a rule's boundary or an accepted implementation. A failure finding that matches one is reported as "contradicts an expected pass".
- **testFailures.** These are blocked flows the fixture must produce. A test failure is never a product finding.
- **states.** The run states a fixture is scored in (issue #146), from `RUN_STATES` in `packages/shared/src/states.ts`. Without it, a fixture is scored at `desktop-1280` and `desktop-1440` only, as every fixture was before states, so no frozen fixture is ever scored at a new state. A defect, pass or test failure may list its own `states`, a subset of its fixture's: fx-33's defect lists `small-320`, and its pass the two desktop sizes. CI runs each state on the fixtures `npm run bench -- states-for <state>` prints, and a run that holds a fixture its state doesn't declare leaves it unscored, with a warning.

## Checks

- `npm run bench -- validate` checks every `expected.json` against the rules and the phase 1 scope. It also checks that every criterion has a failing fixture, that every rule is exercised by at least one fixture, and that `kb/rules/coverage.json` is current. After adding or changing an `expected.json`, run `npm run bench -- coverage` and commit the regenerated file.
- `npm run test:fixtures` loads every page in Chromium. It checks that each element named in `expected.json` exists with that role and name in the CDP tree, and that each seeded defect really behaves as described. This includes fx-13's coverage at 1280×800 and 1440×900.

## The harness

`harness/` runs the agent's generic scenarios on every page: `npm run fixtures:run -- --viewport 1280x800 --out runs/<id>/results.json [--only <ids>] [--jobs 4]`. It runs four pages at a time, each in its own browser context, and lists them in fixture order (decision 145-fixture-pages-run-four-at-once). It enumerates the fixture directories, serves only their pages, discovers targets from each page's accessibility snapshot, and writes a results file for `npm run bench -- score`. It never reads `expected.json` and holds no per-fixture logic; `harness/test/generic.test.ts` fails if its source names a fixture, mentions `expected.json` or uses the expected-data loaders. Its scenarios, in order, each on a freshly loaded page:

1. **initial-state:** the snapshot and reading stream, then the hover-content probe, then the flash-record probe, which records the view until 0.5 s after its first frame, or for 10 s when something on screen changes, then the view-facts probe, whose media and meta refresh facts the 1.2.1 to 1.2.5 and 2.2.1 rules read, then the clock-advance probe (2.2.1), then the reflow probe at 320 px wide (1.4.10) and the orientation probe in the other orientation (1.3.4), then the text-resize probe at 200% zoom (1.4.4) and the text-spacing probe with the 1.4.12 spacing (1.4.12), each of which puts the page back as it found it. Elements presented as controls without a control's role are clicked with the pointer, each on a fresh page.
2. **keyboard-traversal:** the tab sequence, focus styles and obscured focus.
3. **fill-form:** every field in the main form reached with Tab and filled by purpose. Paste is probed first on password and one-time-code fields.
4. **empty-submit, invalid-submit, valid-submit:**
   - The submit control is the form's submit button, otherwise its last activatable element, resolved by role and name.
   - Ambiguous or missing is a test failure. Disabled parks the flow.
   - The control is activated by keyboard, then by Enter in the last text field, then by the pointer.
   - A valid submit that replaces the fields with new ones is recorded as **next-step**, and the next view is filled and submitted.
5. **open-dialog:** every other uniquely named button on a fresh page. A dialog it opens gets the trap probe. Then each such button again, on a fresh page of its own, with the dialog-focus probe: Enter opens the dialog, Escape closes it, and where focus goes is recorded.

The keyboard-traversal flow also runs the widget-keys probe after the tab sequence: each tab list, listbox, combobox and menu button is reached with Tab and only its navigation keys are pressed.

The milestone 2 measurement is in `benchmarks/m2/`.

## Freezing

Fixtures are frozen: add new ones, never edit old ones. The baseline was recorded at the end of milestone 2 (`benchmarks/m2/`), and `npm run bench -- lock` wrote `fixtures.lock.json` with a hash of every file in every fixture directory. `validate` fails if a locked file changes or disappears. New fixtures are allowed and are added to the lock by running `lock` again. The harness and the self-checks are test code, not fixtures, and aren't locked.

When agent output suggests the ground truth is wrong, decision 0007 applies. The corrected truth goes in a new fixture, never an edit to a locked one. It needs a self-check that establishes the fact from the page itself, not with the agent's capture or judgment code, and an entry in 0007's log. The log's one entry so far is fx-13's footer links, corrected before the lock: the milestone 2 measurement found the cookie banner covers them too.
