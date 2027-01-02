# The tab walk closes a modal dialog the page opened wherever focus is

Date: 2027-01-02 · Status: Agent-decided (engineer, issue #308, PR for #308)

**Decision.** When the tab walk makes a change of context again (the replay of decision #96), it closes a modal dialog (`showModal()`) that the page opened during the walk whenever one is open (`newModalOpen`), not only while focus is inside it (`inNewModal`). It presses Escape with focus in the dialog or on the document, up to three times, as before. The fix is in the capture, not in the check: the check still gives one result per stop that carries a change.

**Why.** A page timer's `showModal()` can land after the walk read a stop's window and before the next Tab goes down. That Tab then takes focus from the dialog's last element to the document. The replay asked only whether focus was in the dialog, so it left the dialog open. The stop got "not-replayed", the walk went on inside the dialog, and the dialog's button got a second change, so 3.2.1 gave two inconclusives and never walked the fields behind the dialog (CI run 53304829952). Round 3 of the review of PR 302 had already moved the walk's end ("ended in a modal") off `activeElement` for the same reason. Closing it wherever focus is gives one inconclusive on the stop whose window it opened in, and the walk goes on through the fields behind it.
