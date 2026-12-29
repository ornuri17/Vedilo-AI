// Small pieces the schemas in this package share. Internal: index.ts doesn't re-export this file.

import { z } from "zod";

export const nonEmptyString = z.string().refine((value) => value.trim().length > 0, "must not be empty");

/** True only when A and B are the same type; a schema's inferred type is checked against its interface with it. */
export type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
