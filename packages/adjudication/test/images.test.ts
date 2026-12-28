import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ImageError, imageDataUrl, imageType, stripJpeg, stripPng } from "../src/images.ts";
import { PNG_SIGNATURE, jpegWithExif, pngChunks, pngWithText } from "./helpers.ts";

const decode = (dataUrl: string) => Buffer.from(dataUrl.split(",")[1]!, "base64");

describe("PNG", () => {
  it("keeps the pixels and drops every text, time and other metadata chunk", () => {
    const { bytes, pixels } = pngWithText();
    expect(bytes.toString("latin1")).toContain("Synthetic Tester");
    const url = imageDataUrl(bytes);
    expect(url.startsWith("data:image/png;base64,")).toBe(true);
    const out = decode(url);
    expect(out.toString("latin1")).not.toContain("Synthetic Tester");
    expect(out.toString("latin1")).not.toContain("more metadata");
    expect(pngChunks(out).map((chunk) => chunk.type)).toEqual(["IHDR", "IDAT", "IEND"]);
    const idat = pngChunks(out).find((chunk) => chunk.type === "IDAT")!;
    expect(inflateSync(idat.data).equals(pixels)).toBe(true);
    // The kept chunks are copied whole, CRC and all.
    expect(pngChunks(out)[0]!.data.equals(pngChunks(bytes)[0]!.data)).toBe(true);
  });

  it("drops anything after IEND", () => {
    const { bytes } = pngWithText();
    const out = stripPng(Buffer.concat([bytes, Buffer.from("trailing secret")]));
    expect(Buffer.from(out).toString("latin1")).not.toContain("trailing secret");
  });

  it("refuses a damaged PNG with a clear message", () => {
    const { bytes } = pngWithText();
    expect(() => stripPng(bytes.subarray(0, bytes.length - 2), "shot.png")).toThrow(new ImageError("shot.png is a damaged PNG: chunk IEND runs past the end of the file"));
    expect(() => stripPng(Buffer.concat([PNG_SIGNATURE, Buffer.from([0, 0, 0, 0]), Buffer.from("IEND"), Buffer.alloc(4)]), "shot.png")).toThrow(/doesn't start with IHDR/);
    expect(() => stripPng(bytes.subarray(0, bytes.length - 6), "shot.png")).toThrow("shot.png is a damaged PNG: a chunk header is cut off");
  });
});

describe("JPEG", () => {
  it("keeps the segments that draw it, the scan whole, and drops JFIF, EXIF and the comment", () => {
    const { bytes, drawing } = jpegWithExif();
    expect(bytes.toString("latin1")).toContain("SyntheticCam");
    const url = imageDataUrl(bytes);
    expect(url.startsWith("data:image/jpeg;base64,")).toBe(true);
    const out = decode(url);
    expect(out.equals(drawing)).toBe(true);
    for (const text of ["SyntheticCam", "Exif", "JFIF", "synthetic editor"]) expect(out.toString("latin1")).not.toContain(text);
  });

  it("refuses a damaged JPEG or a marker it doesn't read", () => {
    const { drawing } = jpegWithExif();
    expect(() => stripJpeg(drawing.subarray(0, drawing.length - 2), "shot.jpg")).toThrow(new ImageError("shot.jpg is a damaged JPEG: it has no end marker"));
    const withDht = Buffer.concat([drawing.subarray(0, 2), Buffer.from([0xff, 0xf0, 0, 2]), drawing.subarray(2)]);
    expect(() => stripJpeg(withDht, "shot.jpg")).toThrow("shot.jpg uses a JPEG marker this tool doesn't read (0xFFF0)");
  });
});

describe("other types", () => {
  it("refuses anything but PNG and JPEG, judged by the bytes and not the name", () => {
    for (const bytes of [Buffer.from("GIF89a..."), Buffer.from("RIFF....WEBPVP8 "), Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), Buffer.alloc(0)]) {
      expect(imageType(bytes)).toBeNull();
      expect(() => imageDataUrl(bytes, "evidence.png")).toThrow(new ImageError("evidence.png is not a PNG or JPEG image. Only PNG and JPEG can be used as evidence; convert it first."));
    }
  });
});
