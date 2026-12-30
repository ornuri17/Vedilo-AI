// The expected.json format: what each fixture must and must not produce, and in which run states.

import { z } from "zod";
import { DESKTOP_STATE_IDS, FAILURE_VERDICTS, RUN_STATE_IDS, SEVERITIES, TEST_FAILURE_REASONS, type RunStateId } from "@ally-ai/shared";
import { SCENARIOS } from "./scenarios.ts";

const nonEmptyString = z.string().refine((value) => value.trim().length > 0, "must not be empty");

export const expectedElementSchema = z
  .strictObject({
    role: nonEmptyString,
    name: z.string(), // empty when the element has no accessible name
    // An unnamed element is identified by its text content instead (empty if it has none), so a
    // finding can't match it just by naming some other unnamed element with the same role.
    text: z.string().optional(),
  })
  .refine((element) => (element.name.trim() === "") === (element.text !== undefined), {
    message: "give text exactly when the name is empty",
    path: ["text"],
  });

/**
 * The run states a fixture, or one of its entries, is scored in (issue #146). A fixture without
 * `states` is scored in the two desktop sizes only, as every fixture was before states; an entry
 * without it applies in every state of its fixture. A run in a state its fixture doesn't declare
 * never scores that fixture, since any failure finding expected.json doesn't list there would count
 * as a false positive.
 */
const statesField = z
  .array(z.enum(RUN_STATE_IDS as [RunStateId, ...RunStateId[]]))
  .min(1)
  .refine((states) => new Set(states).size === states.length, "lists a state twice")
  .optional();

const entryFields = {
  wcag: nonEmptyString,
  rule: nonEmptyString,
  scope: z.enum(["elements", "page"]),
  elements: z.array(expectedElementSchema),
  scenarios: z.array(z.enum(SCENARIOS)).min(1),
  note: nonEmptyString,
  states: statesField,
};

export const expectedDefectSchema = z.strictObject({
  id: nonEmptyString,
  ...entryFields,
  verdict: z.enum(FAILURE_VERDICTS),
  severity: z.enum(SEVERITIES),
});

export const expectedPassSchema = z.strictObject({
  id: nonEmptyString,
  ...entryFields,
});

export const expectedTestFailureSchema = z.strictObject({
  reason: z.enum(TEST_FAILURE_REASONS),
  note: nonEmptyString,
  states: statesField,
});

export const expectedFixtureSchema = z.strictObject({
  fixture: z.string().regex(/^fx-\d{2}$/),
  title: nonEmptyString,
  kind: z.enum(["seeded", "correct"]),
  page: nonEmptyString,
  states: statesField,
  defects: z.array(expectedDefectSchema),
  passes: z.array(expectedPassSchema),
  testFailures: z.array(expectedTestFailureSchema),
});

export type ExpectedElement = z.infer<typeof expectedElementSchema>;
export type ExpectedDefect = z.infer<typeof expectedDefectSchema>;
export type ExpectedPass = z.infer<typeof expectedPassSchema>;
export type ExpectedEntry = ExpectedDefect | ExpectedPass;
export type ExpectedTestFailure = z.infer<typeof expectedTestFailureSchema>;
export type ExpectedFixture = z.infer<typeof expectedFixtureSchema>;

/** The states the fixture is scored in: its own list, or the two desktop sizes. */
export function fixtureStates(fixture: ExpectedFixture): readonly RunStateId[] {
  return fixture.states ?? DESKTOP_STATE_IDS;
}

/**
 * Whether a run in `state` scores something declared for `states`. A run that recorded no state
 * is one of the desktop runs from before states, so a desktop state is enough.
 */
function inState(states: readonly RunStateId[], state: string | undefined): boolean {
  return state === undefined ? states.some((id) => DESKTOP_STATE_IDS.includes(id)) : (states as readonly string[]).includes(state);
}

/** Whether a run in `state` (undefined: a desktop run that recorded none) scores this fixture. */
export function scoredIn(fixture: ExpectedFixture, state: string | undefined): boolean {
  return inState(fixtureStates(fixture), state);
}

/**
 * The fixture as a run in `state` scores it: only the defects, passes and test failures that apply
 * there, as the same objects, so outcomes still compare with the suite's entries by identity.
 * Undefined when the run doesn't score the fixture at all.
 */
export function fixtureInState(fixture: ExpectedFixture, state: string | undefined): ExpectedFixture | undefined {
  if (!scoredIn(fixture, state)) return undefined;
  const applies = (entry: { states?: readonly RunStateId[] | undefined }) => inState(entry.states ?? fixtureStates(fixture), state);
  return { ...fixture, defects: fixture.defects.filter(applies), passes: fixture.passes.filter(applies), testFailures: fixture.testFailures.filter(applies) };
}

/** The fixtures a run in `state` scores, in suite order: what CI passes to the harness's --only. */
export function fixturesForState(suite: ExpectedFixture[], state: RunStateId): string[] {
  return suite.filter((fixture) => scoredIn(fixture, state)).map((fixture) => fixture.fixture);
}
