// The unit tests check which chunks and segments are kept. This one checks that a real image still
// draws the same pixels: Chromium encodes a PNG and a JPEG, the test adds metadata, strips it, and
// Chromium decodes both files.

import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { imageDataUrl } from "../src/images.ts";
import { PNG_SIGNATURE, exifSegment, pngChunks } from "./helpers.ts";
import { crc32 } from "node:zlib";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
  await page.setContent("<!doctype html><title>images</title>");
});
afterAll(async () => browser?.close());

/** An 8x8 image with four coloured quarters, encoded by the browser. */
async function encoded(type: "image/png" | "image/jpeg"): Promise<Buffer> {
  const url = await page.evaluate((mime) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    const context = canvas.getContext("2d")!;
    for (const [x, y, colour] of [[0, 0, "#c00"], [4, 0, "#0a0"], [0, 4, "#00c"], [4, 4, "#fc0"]] as const) {
      context.fillStyle = colour;
      context.fillRect(x, y, 4, 4);
    }
    return canvas.toDataURL(mime, 1);
  }, type);
  return Buffer.from(url.split(",")[1]!, "base64");
}

async function pixels(dataUrl: string): Promise<number[]> {
  return page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, canvas.width, canvas.height).data];
  }, dataUrl);
}

function textChunk(text: string): Buffer {
  const data = Buffer.from(text, "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from("tEXt", "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

describe("stripped images draw the same pixels", () => {
  it("PNG with a text chunk", async () => {
    const original = await encoded("image/png");
    const ihdrEnd = 8 + 12 + pngChunks(original)[0]!.data.length;
    const tagged = Buffer.concat([original.subarray(0, ihdrEnd), textChunk("Author\0Synthetic Tester"), original.subarray(ihdrEnd)]);
    expect(tagged.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    const stripped = imageDataUrl(tagged);
    expect(Buffer.from(stripped.split(",")[1]!, "base64").toString("latin1")).not.toContain("Synthetic Tester");
    expect(await pixels(stripped)).toEqual(await pixels(`data:image/png;base64,${original.toString("base64")}`));
  });

  it("JPEG with EXIF", async () => {
    const original = await encoded("image/jpeg");
    const tagged = Buffer.concat([original.subarray(0, 2), exifSegment("SyntheticCam"), original.subarray(2)]);
    const stripped = imageDataUrl(tagged);
    const bytes = Buffer.from(stripped.split(",")[1]!, "base64");
    expect(bytes.toString("latin1")).not.toContain("SyntheticCam");
    expect(bytes.toString("latin1")).not.toContain("JFIF");
    expect(await pixels(stripped)).toEqual(await pixels(`data:image/jpeg;base64,${original.toString("base64")}`));
  });
});
