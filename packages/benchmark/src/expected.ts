// The expected.json format: what each fixture must and must not produce.

import { z } from "zod";
import { FAILURE_VERDICTS, SEVERITIES, TEST_FAILURE_REASONS } from "@ally-ai/shared";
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

const entryFields = {
  wcag: nonEmptyString,
  rule: nonEmptyString,
  scope: z.enum(["elements", "page"]),
  elements: z.array(expectedElementSchema),
  scenarios: z.array(z.enum(SCENARIOS)).min(1),
  note: nonEmptyString,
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
});

export const expectedFixtureSchema = z.strictObject({
  fixture: z.string().regex(/^fx-\d{2}$/),
  title: nonEmptyString,
  kind: z.enum(["seeded", "correct"]),
  page: nonEmptyString,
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
