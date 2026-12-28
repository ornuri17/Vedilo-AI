// The fixed vocabulary of generic sign-up intents. Expected entries say in which scenarios a defect
// can be observed, result flows say which scenario each flow ran, and plan flows say which scenario
// they carry out. Nothing here is specific to a product.

export const SCENARIOS = [
  "initial-state", // inspect the view as loaded: tree, reading stream, attributes
  "keyboard-traversal", // move through the view with Tab and Shift+Tab
  "fill-form", // type values into the fields
  "empty-submit", // submit with required fields empty
  "invalid-submit", // submit with malformed values
  "valid-submit", // submit valid values
  "open-dialog", // open a dialog and try to leave it
  "next-step", // complete one step of a multi-step flow and continue
] as const;

export type Scenario = (typeof SCENARIOS)[number];

/**
 * A step the team's own test performed (auditStep): Ally AI didn't plan it and doesn't know its
 * intent, only that it acted on the page. It is kept out of SCENARIOS, which plans and expected
 * entries name: no plan carries out a team step and no fixture can expect one.
 */
export const TEAM_STEP = "team-step";

/** Every scenario an observation can carry: the planned ones and the team step. */
export type ObservedScenario = Scenario | typeof TEAM_STEP;
