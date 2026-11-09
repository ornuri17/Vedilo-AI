# 0005 — Capture, observations and semantic keys

Date: 2026-11-02 · Status: accepted

**Decision.** Phase 1 capture (`packages/capture`) works as follows.

- **Source of truth.** `ChromeTreeProvider` reads Chromium's full accessibility tree with CDP's `Accessibility.getFullAXTree`. It never uses `page.accessibility`, which is deprecated.
- **Normalization.** A snapshot drops nodes Chromium marks as ignored, and also drops `InlineTextBox` nodes. It also prunes *plain wrappers*: unnamed generics that aren't focusable, have no click signal or pointer cursor, aren't a live region and aren't fixed or sticky. Children of anything dropped move up to the nearest kept ancestor. Wrappers carry no meaning, but they make keys and diffs churn whenever a page re-renders.
- **DOM facts.** A snapshot adds allow-listed facts about the element behind each node, gathered in one batched page call: tag, `type`, `autocomplete`, `tabindex`, an `href` fragment, `role`, `inputmode`, the pointer cursor, fixed or sticky position, and bounds in document coordinates.
- **Click signals.** Each element records every signal that shows it handles clicks (`clickSignals`), so a finding can say how capture knew:
  - `own-listener`: a click or pointer listener on the element itself. It is read through CDP, only for elements that look clickable (pointer cursor or tabindex) but aren't natively interactive.
  - `react-delegated`: React attaches one listener to its root container and keeps each element's handlers on the element, under `__reactProps$…` in React 17 and later and `__reactEventHandlers$…` in React 16. Capture reads that property; it never calls page code.
  - `solid-delegated`: Solid delegates to the document and keeps handlers on the element as `$$click` and similar.
  - `svelte-delegated` (added in PR B): Svelte 5 delegates click, pointer and mouse events to its root and keeps each handler on the element as `__click` (a function, or an array whose first item is the function) and likewise `__mousedown`, `__mouseup`, `__pointerdown` and `__pointerup`. Svelte 4 attached real listeners, which `own-listener` already covered.

  Vue, Preact and Angular attach real listeners to the element, so `own-listener` covers them. fx-24 is a React-style delegated div with no pointer cursor. It was written before this detection existed, and capture pruned it as a wrapper. An unnamed node that could be a finding's element records its text content, which milestone 1's matching uses to identify it (decision 0004).
- **Semantic keys.** A key is a hash of four things:
  - the node's role
  - its label: the normalized name, or `text:` plus its text when it has no name
  - the roles and labels of its structural ancestors: landmarks, forms, dialogs, groups, lists and the like
  - its index among nodes with the same role and label under the same structural ancestor

  Generic wrappers aren't part of the path, and the page title isn't part of the root, so keys survive re-rendering, extra wrappers, inserted siblings and title changes. The self-checks show this on fx-21 to fx-23: a submit that replaces every node keeps every control's key. A real change to a name or position changes the key.
- **Diffs** compare snapshots by key. They report the nodes added and removed, the fields that changed (name, description, text, value, each state, the describedby, errormessage and labelledby relations), where focus moved, and which live regions' text changed.
- **Settle** waits for the step's own signal, never for network idle. A read-only MutationObserver watches for aria-invalid changes, live-region content, aria-busy clearing, focus moves, and as a weak signal any other DOM change. While anything is `aria-busy="true"`, the step isn't settled. A signal settles the step after a short quiet period. When the budget runs out, the wait continues once with a longer retry budget (1.5 s, then 4 s more by default), and the result records whether the retry was used.
- **Targets** are resolved by role and name, or role and text when there's no name, and must match exactly one visible, enabled element. No match gives `target_not_found` and several give `ambiguous_target`. When matches exist but are all disabled, the result is `target_disabled`, which says the step can't run without claiming the target is missing.
- **Input is trusted.** Focus is moved with Tab and confirmed by comparing the focused element's backend node id with the snapshot. Every action uses `page.keyboard` or `page.mouse`. Page functions only read; nothing is dispatched from page scripts.
- **Not comparable means inconclusive.** When the focus-style probe can't compare its two screenshots (`screenshotChanged: null`), that is no evidence either way. The `focus.visible` check returns `inconclusive` for that control, never `pass`, and a judgment unit test runs the case through `judge` (decision 0006).
- **Probes** are generic measurements with no fixture knowledge:
  - **Keyboard traversal:** the tab sequence, plus each stop's focused and unfocused computed styles and a screenshot of its box with an 8 px margin. Screenshots are compared pixel by pixel with the area around whichever other element has focus masked out, because an adjacent control's focus ring can reach into the margin. When moving focus on scrolls the page, the focused shot's scroll is restored for the unfocused shot, without moving focus, and then put back (PR B). Shots that still differ in scroll count as not comparable, never as a change. An outline whose style is `none` isn't painted, so its width, colour and offset are left out of the style comparison; browsers change them on focus anyway.
  - **Obscured focus:** a 3×3 hit test over the focused element against fixed and sticky content.
  - **Trap:** Tab, Shift+Tab and Escape up to a limit, then Enter and Space on each control reached inside.
  - **Paste:** clipboard plus the keyboard shortcut.
  - **Pointer activation:** a real click, then a diff of the state.
  - **Activation** (PR B): how a step's target was activated (keyboard, Enter in a field, or the pointer, tried in that order) and whether the page changed. A change in an unfocused field's appearance counts as a change even when the tree didn't change.
  - **Field style and summary links** (PR B): each field's border, outline, box-shadow, background and validity before and after a submit, and whether an error-summary link moves focus to the field it points at.
- **The Browse Mode walker** emulates NVDA's reading stream in document order: text leaves, controls with their names and descriptions, headings and landmark boundaries, plus the H, D and F quick-navigation lists. Nothing is announced twice: wrappers say nothing, a control's own text isn't read again, and a label read just before its control merges into it.
- **Evidence** is stored locally under `runs/`, which is gitignored, behind an `EvidenceStore` interface that S3 storage can implement later. JSON and text are scrubbed on the way in: email addresses, six- to eight-digit codes, JWTs and long opaque tokens are masked, and password values are replaced outright.

**Why.** Judgment can only be as good as its observations, and every one of these choices removes a way for capture to report noise as a defect. Keys must survive re-renders, so a rebuilt form isn't read as "everything was replaced". Settle must wait for meaning, not timers, so slow but correct pages (fx-15) aren't judged early. Screenshot comparison must not mistake a neighbour's focus ring for an indicator. Wherever capture can't establish a fact, it says so (null, `target_disabled`, a retried settle) rather than guessing, so checks can return `inconclusive`.

**Known limitations, for later milestones.**

- **Isolated world (milestone 6).** The settle observer and the read-only page functions run in the page's main world, so a hostile page could tamper with them. Moving them to an isolated world is part of the untrusted-content hardening.
- **Screenshots (milestone 6).** Screenshots aren't blurred yet.
- **Hand-written delegation.** A page that keeps no per-element handler state, such as a single document listener that switches on the event target, can't be attributed to an element statically. A capture test pins this. The pointer probe still shows whether clicking an element changes the page when the harness targets it. The `role-exposed` rule records the limitation.
- **Speech (phase 2).** The observation contract's assistive-technology part (`utterances`) is defined but empty until NVDA capture exists.

**Found while building capture.** The fixtures hid their empty `role=status` and `role=alert` containers with `display: none` until their message arrived. They now stay rendered with no padding, a CSS-only change made before any check existed. Two separate things are involved:

- **What ARIA22 requires.** [ARIA22, Using role=status to present status messages](https://w3.org/WAI/WCAG22/Techniques/aria/ARIA22), test procedure step 1: the container must have `role="status"` before the status message occurs. The fixtures already met this, because the role was on the container from page load. The citation was verified by the project owner. This session's egress gateway refused www.w3.org, so the page wasn't fetched here.
- **What the change is for.** Keeping the container rendered, not `display: none`, goes beyond ARIA22. It reflects screen-reader behaviour: a `display: none` container isn't in the accessibility tree, and a live region that isn't exposed when its content changes may not be announced. The baseline now satisfies ARIA22 and holds up under that behaviour. Checks must not treat "rendered" as an ARIA22 requirement.
