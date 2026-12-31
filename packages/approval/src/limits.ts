// The limits on a person's answers, shared by `approve` (which refuses answers over them) and the
// approval page (which blocks an export over them). Their own module, so the page doesn't import
// approve.ts, which imports plan.ts, which writes the page.

/** The longest text a person's answer may hold, per item, so a pasted page can't ride along. */
export const MAX_ANSWER_TEXT = 1000;
export const MAX_MISSING_FLOWS = 20;
