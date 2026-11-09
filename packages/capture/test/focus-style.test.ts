import { describe, expect, it } from "vitest";
import type { FocusStyle } from "@ally-ai/shared";
import { sameFocusStyle } from "../src/index.ts";

const BASE: FocusStyle = {
  outlineStyle: "none", outlineWidth: "0px", outlineColor: "rgb(0, 0, 0)", outlineOffset: "0px", boxShadow: "none",
  borderColor: "rgb(51, 51, 51)", borderWidth: "1px", backgroundColor: "rgb(255, 255, 255)", textDecoration: "none",
};

describe("sameFocusStyle", () => {
  it("treats outlines that aren't painted as the same, whatever their colour, width or offset", () => {
    expect(sameFocusStyle(BASE, { ...BASE, outlineColor: "rgb(16, 16, 16)", outlineOffset: "2px", outlineWidth: "1px" })).toBe(true);
  });

  it("sees a painted outline, and any other change, as different", () => {
    expect(sameFocusStyle(BASE, { ...BASE, outlineStyle: "auto", outlineWidth: "1px" })).toBe(false);
    expect(sameFocusStyle({ ...BASE, outlineStyle: "solid", outlineWidth: "2px" }, { ...BASE, outlineStyle: "solid", outlineWidth: "2px", outlineColor: "rgb(0, 80, 200)" })).toBe(false);
    expect(sameFocusStyle(BASE, { ...BASE, boxShadow: "rgb(0, 80, 200) 0px 0px 0px 3px" })).toBe(false);
  });
});
