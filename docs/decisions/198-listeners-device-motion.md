# Listener facts, a device-motion probe and a code-only check for 2.5.4, with candidates for 2.5.1 and 2.5.7

Date: 2026-12-31 · Status: Agent-decided (tech lead on #70, "Technical plan (wave 2 detection code)", card 8; engineer, issue #198, the choices marked as the engineer's). Feature H (#70), wave 2, code only. Nothing protected changes. The rule file, spec rows, `scope.ts`, fixtures, the registration in `CHECKS` and `checks/index.ts`, and `audit`'s needs and opt-in name come with the rule card, which Or merges.

**Decision.** Nothing read a page's gesture, drag or motion listeners, so 2.5.1, 2.5.4 and 2.5.7 couldn't be looked at. Now:

- **`ListenersFacts`** (`packages/shared/src/listener-facts.ts`), read by `readListeners` (`packages/capture/src/listeners.ts`) into the `listeners` group that decision #190 declared on `ViewFacts`. It holds:
  - the window's `devicemotion`, `deviceorientation` and `deviceorientationabsolute` listener counts;
  - the same counts for the windows of the page's frames, summed, with how many frames there are and how many windows were read (`frameMotion`);
  - the gesture events the window listens for;
  - each node that listens for a touch, pointer, `mousemove`, Safari gesture, drag and drop or wheel event, or has `draggable="true"`: the document, the body or an element, with its tree key and role, its event types and whether it is draggable. At most 500 such nodes are kept, in tree order, and the rest are counted.
- **The `device-motion` probe** (`packages/capture/src/device-motion.ts`, risk `submit` as card 0 set). It runs only when the window listens for device motion or orientation. It sets the browser's motion and orientation readings through CDP virtual sensors: the browser sends the events, never a page script. It records whether the motion changed the page, and clears the readings afterwards.
- **`packages/judgment/src/checks/gestures.ts`** exports `motionActuation` (`rule.input.motion-actuation` v1, in `GESTURE_CHECKS`) and the pure functions `gestureCandidates()` and `draggingCandidates()`. None of them is in `CHECKS` or `checks/index.ts`.

**Why.** Code can see whether a page listens for motion and whether a shake changes it. It can't see whether a control does the same thing, or whether the response to motion can be turned off. So the check passes a page that doesn't listen, and leaves every page that does to a person. Whether a gesture or a drag has a one-pointer way to do the same is the same kind of question, so 2.5.1 and 2.5.7 get candidates and no verdict.

## Choices from the plan (tech lead)

- The listeners are read through `DOMDebugger.getEventListeners`, on the window, the document, the body and the tree's nodes, capped at 500 nodes.
- The probe sets the readings through CDP and clears them afterwards.
- The check gives `pass` or `inconclusive`. No verdict for 2.5.1 or 2.5.7.
- Nothing is protected, and no model call is made. The PR reports the added time on fx-01 and on the largest fixture.

## The engineer's choices

- **The listeners come from one call each, not one per node.** `getEventListeners` on the document with `depth: -1` and `pierce: true` returns every node's listeners, each with its backend node id: 5,000 listeners in 15 ms. One more call reads the window. One evaluate lists the `draggable="true"` elements of the top document and its open shadow roots, and that costs about as much as the images reader. Closed shadow roots come through `pierce` as well.
- **Every draggable element is kept or counted.** The evaluate lists the first 1,000 `draggable="true"` elements and counts all of them. Past 1,000, each node with gesture listeners that isn't listed is asked whether it is one of the rest, and is marked draggable when it is. The rest are counted in `nodesNotRead`. Asking costs one call per node with listeners, so only a page with more than 1,000 draggable elements pays it. (Review round 1 of PR 246: `nodesNotRead` was 500 on a page of 1,200 draggable buttons.)
- **`draggable` means the attribute,** `draggable="true"` in any case. Links and images are draggable by default, and counting them would make every link a 2.5.7 candidate.
- **A node the tree leaves out is kept, with `near`.** A plain `div` with touch listeners, the usual surface for a carousel or a map, has no node in the tree. It is kept, and `near` gives its first child in the tree, or else its nearest ancestor in the tree, so a person can find it. One `Accessibility.getPartialAXTree` call per such node finds it, at about 0.7 ms each. Such nodes are sorted just after their `near` node.
- **Nodes in a frame are counted, not read** (`nodesInFrames`), like the rest of the view facts. `pierce` also returns a same-process frame's nodes. A node not in the tree is asked in its own realm whether `defaultView` is `top`, because a function sent with several frames' nodes runs in the first one's realm.
- **Each frame's window is read for motion listeners** (`frameMotionListeners`). A frame has a window of its own, and a page can put its shake handler there, so a page with an unread frame can't pass (review round 1 of PR 246).
  - Each window is read in its frame's default context. An isolated world's `window` shows none of the page's listeners (tried), and `window` in a context can't be replaced by page script.
  - The page's same-process frames come from its frame tree. An out-of-process frame has a CDP session of its own, which holds its frame and its same-process children. Each read uses a new session that enables Runtime to learn the default contexts, and is closed after it. It reads only: it sets no override, so closing it resets nothing.
  - `frames` is the number of frames Playwright knows, `read` the number of windows read. A frame whose window can't be read is `frames - read`.
  - The motion is still sent only when the top window listens. When only a frame listens, the probe records the frames' counts and sends nothing, and the check is inconclusive.
- **The motion is sent in a fresh tab, not in the page under test.** Chromium connects a page to its sensors when the page starts listening. A page that found no sensor then gets one event with nulls and nothing more, whatever CDP sets later (tried: overrides after load, a freeze and resume, hiding and showing the tab). So the probe:
  1. opens a tab in the run's own browser context, which has its cookies, viewport and network guard;
  2. turns on the five virtual sensors (accelerometer, linear-acceleration, gyroscope, relative- and absolute-orientation) before it loads the page's URL there;
  3. checks that the page started a sensor (`requestedSamplingFrequency` above 0), and reports `not-delivered` when it didn't, such as a listener added only after some input.

  The page under test is only read: its window listeners, its permissions and its tree. A failed load, or a load that ends at another URL, is `not-loaded`.
- **The motion.**
  - A side-to-side shake of about 2 g, six readings that alternate in sign. Shake detectors look at the change between readings, so a single constant reading wouldn't count.
  - Then a 45° tilt forward, back, left and right, ending flat. All five sensors are set at each step: Chromium sends `devicemotion` only once the accelerometer, linear acceleration and gyroscope all have a reading.
  - 13 steps at 80 ms, then 300 ms for the page to show what happened.
- **A still window first, as the control.** The probe reads the tree, waits as long as the motion takes with no input, then reads it again. A change in the motion window is dropped when its node, or its node's parent, changed in the still window. The parent matters because a text that changes gets a new key each time (a ticking clock), while its paragraph stays.
- **The sensor permissions are granted, and put back as they were.** Chromium sends no motion events until `accelerometer`, `gyroscope` and `magnetometer` are granted; it keeps the three as one "sensors" permission. The probe reads their states in the page under test, grants them for the page's origin, and sets them back afterwards. It throws (`environment_error`) when they don't read the same as before.
  - The states are read in an isolated world of the page's main frame (`Page.createIsolatedWorld`), not through `page.evaluate`. Page script can replace `navigator.permissions.query` in its own world, which would let a page pick the permissions the probe restores, or make it throw (review round 1 of PR 246). A test page that does so gets its real states back.
  - It sets them through one browser-level CDP session per browser, which is never detached. When a session that set an override detaches, Chromium resets every permission override of the browser context, including the ones the run granted through Playwright. The fresh tab's own session would do that when the tab closes.
  - A persistent context has no browser object, so there the probe throws and does nothing.
- **The readings are cleared, and the browser is asked.** Every sensor override is turned off, and `Emulation.getOverriddenSensorInformation` must then fail for all five ("not being overridden"); otherwise the probe throws. A test checks that all five are overridden before the clear and none after, and that a page loaded in the context afterwards hears no reading.
- **What the check says, per page.** The first probe of a page wins over its view facts.
  - Neither the window nor any frame's window has a motion listener, and every frame's window was read: pass. Its assumptions name what isn't seen: the Generic Sensor API (`new Accelerometer()`), a camera, and a one-time listener (see Limits).
  - The window has none, but a frame's window does, or a frame's window couldn't be read: inconclusive, with the counts. A cross-origin frame with no `allow` for the sensors gets no motion events, so it could count as not listening; that is the rule card's call, and until then it is inconclusive like any other.
  - The motion changed the page: inconclusive. A person checks for a control that does the same and a way to turn the response off. The probe's record is the evidence, and no element is cited, because the keys are the fresh tab's.
  - Unchanged, not delivered, not loaded, or a listener in the facts with no probe: inconclusive, each with its reason.
- **The candidates.** Each lists the window and the nodes with their reasons, elements first, more reasons first, then tree order, cut to 20.
  - 2.5.1: `touch` (touch listeners, whose handlers can read several fingers), `gesture-events` (Safari's pinch and rotate), and `path` (a move listener beside a down listener).
  - 2.5.7: `draggable`, `drag-events` (drag and drop listeners) and `pointer-move` (`pointermove`, `mousemove` or `touchmove`).
  - Wheel listeners are read, but they make no 2.5.1 candidate: almost every custom scroll box has one.
- **The rule id** `rule.input.motion-actuation` names 2.5's "Input Modalities". The rule card may rename it when it writes the rule.
- **Card 0's test blocks** now check what card 8 built:
  - `wave2-facts.browser.test.ts`: the `listeners` group is read;
  - `wave2-probes.browser.test.ts`: a `device-motion` step completes its flow.

## Checked

- **Every fixture page (52), read only.** None listens for a gesture, a drag or motion, or marks anything draggable. The facts have no node, the check passes each page from both the facts and the probe (`no-listener`), and there are no candidates. Two runs give byte-identical facts, probe results, check results and candidates. The page's HTML is the same before and after.
- **The fixture harness on main and on this branch** for fx-01, fx-16 and fx-36 (the largest page) gives a byte-identical `results.json` and the same evidence files. The JSON evidence differs only in times and the local server's port. Screenshots differ in bytes, as they do between two runs of main. The check isn't in `CHECKS`, so the suite still scores against `benchmarks/m4/` with no regression.
- **Added time**, median of 25 reads at 1280 by 800:
  - `readListeners` takes 3.6 ms on fx-01 (`readViewFacts` 41 ms) and 3.9 ms on fx-36 (55 ms);
  - on a page of 3,000 buttons, 600 of them listened to, it takes 41 ms;
  - on a page of 600 plain `div`s with touch listeners, at the cap of 500 `near` lookups, it takes 181 ms.
  - reading the frames' windows adds nothing on a page with no frame, and 3.2 ms on fx-34 (one frame).

  The probe adds nothing to a page that doesn't listen, beyond one window read. On a page that does, it takes about 3.5 s plus one load of the page.

## Limits

- The top window and every frame's window are read for motion listeners. The Generic Sensor API and motion seen by a camera aren't, and a pass says so.
- On a secure origin with no real sensors, Chromium sends one empty `devicemotion` and `deviceorientation` event soon after a listener is added (`acceleration` null). That event uses up a `{ once: true }` listener. A page that feature-detects with a one-time listener and adds its real one only when a reading comes has no listener left on the page under test, so it passes, though on a phone it would respond to motion. That may be too rare to handle; a pass's assumptions say so.
- A listener added after some input isn't there on a fresh load (`not-delivered`). A page that needs a step before it responds to motion needs a person.
- A change in the same node or parent as something that changed by itself in the still window isn't counted.
- The probe loads the page's URL again: a page reached by a form post or an app route that the URL doesn't restore is a different page there. Its risk class is `submit` for that reason as well.
