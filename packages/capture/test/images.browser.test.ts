// The image reader (decision #191) on pages built here: every kind of image, its alt (scrubbed, cut,
// and whether it is a file name), the author's other names, hidden and presentational images, the
// rendered size, the control around it, a canvas's fallback content, open shadow roots and the cap.
// Never a source.

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ImageFacts, ImagesFacts } from "@ally-ai/shared";
import { captureTree, readImages, readViewFacts } from "../src/index.ts";
import { MAX_IMAGES } from "../src/images.ts";
import { launch, openHtml } from "./helpers.ts";

// A 1-pixel GIF: the tests never load an image from a server, so no source can be in a test's facts by accident.
const GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => browser?.close());

async function imagesOf(body: string): Promise<ImagesFacts> {
  const { page, close } = await openHtml(browser, body);
  try {
    const tree = await captureTree(page);
    const facts = await readImages(page, tree);
    if (!facts) throw new Error("no image facts");
    for (const image of facts.images) if (image.key !== undefined) expect(tree.snapshot.nodes[image.key], image.kind).toBeDefined();
    return facts;
  } finally {
    await close();
  }
}

/** Only the fields a test names, so each test reads as the facts it is about. */
const pick = (images: ImageFacts[], ...fields: (keyof ImageFacts)[]) => images.map((image) => Object.fromEntries(fields.map((field) => [field, image[field]])));

describe("readImages", () => {
  it("reads every kind, in document order, with its tree key and name", async () => {
    const { images, imagesNotRead } = await imagesOf(`
      <img src="${GIF}" width="40" height="30">
      <img src="${GIF}" alt="A red bicycle" width="40" height="30">
      <input type="image" src="${GIF}" width="20" height="20">
      <map name="m"><area shape="rect" coords="0,0,10,10" href="/a" alt="Europe"></map>
      <img src="${GIF}" usemap="#m" alt="World map" width="60" height="30">
      <svg width="20" height="20"><title>Sales chart</title><circle cx="5" cy="5" r="4"/><svg><rect width="2" height="2"/></svg></svg>
      <canvas width="20" height="20"></canvas>
      <div role="img" aria-label="Five stars" style="width: 50px; height: 10px"></div>`);
    expect(imagesNotRead).toBe(0);
    expect(pick(images, "kind", "name", "alt", "labelled")).toEqual([
      { kind: "img", name: "", alt: null, labelled: false },
      { kind: "img", name: "A red bicycle", alt: "A red bicycle", labelled: false },
      // Chromium's default name for an image input the author gave nothing.
      { kind: "input-image", name: "Submit", alt: null, labelled: false },
      // An area is a link in the tree, with no box.
      { kind: "area", name: "Europe", alt: "Europe", labelled: false },
      { kind: "img", name: "World map", alt: "World map", labelled: false },
      // The nested svg is part of the outer one, not an image of its own.
      { kind: "svg", name: "Sales chart", alt: null, labelled: true },
      { kind: "canvas", name: "", alt: null, labelled: false },
      { kind: "role-img", name: "Five stars", alt: null, labelled: true },
    ]);
    // Chromium leaves an empty canvas out of the tree.
    expect(images.map((image) => image.key !== undefined)).toEqual([true, true, true, true, true, true, false, true]);
    expect(images[6]!.fallback).toEqual({ text: "", elements: 0 });
  });

  it("tells a file-name alt from a description, counts alt words, and keeps a blank alt apart from an empty one", async () => {
    const { images } = await imagesOf(`
      <img src="${GIF}" alt="IMG_0042.png" width="40" height="30">
      <img src="${GIF}" alt="photo.JPEG" width="40" height="30">
      <img src="/pictures/team-day.jxl" alt="team-day.jxl" width="40" height="30">
      <img src="/pictures/team-day.jxl" alt="Team day" width="40" height="30">
      <img src="${GIF}" alt="The team on a sunny day" width="40" height="30">
      <img src="${GIF}" alt="" width="40" height="30">
      <img src="${GIF}" alt="   " width="40" height="30">`);
    expect(pick(images, "alt", "altWords", "altIsFileName")).toEqual([
      { alt: "IMG_0042.png", altWords: 1, altIsFileName: true },
      { alt: "photo.JPEG", altWords: 1, altIsFileName: true },
      // The same as the last part of its source path, with an extension the list doesn't name.
      { alt: "team-day.jxl", altWords: 1, altIsFileName: true },
      { alt: "Team day", altWords: 2, altIsFileName: false },
      { alt: "The team on a sunny day", altWords: 6, altIsFileName: false },
      { alt: "", altWords: 0, altIsFileName: false },
      { alt: " ", altWords: 0, altIsFileName: false },
    ]);
    // alt="" leaves the tree; an alt of spaces only stays in it as an image with no name.
    expect(images.slice(5).map((image) => image.key !== undefined)).toEqual([false, true]);
  });

  it("never takes an alt for a file name only because it equals an extensionless last path part", async () => {
    const { images } = await imagesOf(`
      <button><img src="/icons/search" alt="search" width="16" height="16"></button>
      <img src="/team/Jane%20Doe" alt="Jane Doe" width="40" height="30">
      <img src="/cdn/image/upload/w_200/logo" alt="logo" width="40" height="30">
      <img src="/team/Jane%20Doe/" alt="Jane Doe" width="40" height="30">
      <img src="/img/v1.2" alt="v1.2" width="40" height="30">
      <img src="/img/hero.webp?w=200" alt="hero.webp" width="40" height="30">
      <img src="/img/Jane%20Doe.avif" alt="Jane Doe.avif" width="40" height="30">`);
    expect(pick(images, "alt", "altIsFileName")).toEqual([
      { alt: "search", altIsFileName: false },
      { alt: "Jane Doe", altIsFileName: false },
      { alt: "logo", altIsFileName: false },
      { alt: "Jane Doe", altIsFileName: false },
      // ".2" is one character, not an extension.
      { alt: "v1.2", altIsFileName: false },
      { alt: "hero.webp", altIsFileName: true },
      { alt: "Jane Doe.avif", altIsFileName: true },
    ]);
  });

  it("never keeps a source, scrubs an alt and cuts it to 80 characters, counting its words first", async () => {
    const long = Array.from({ length: 30 }, (_, at) => `word${at}`).join(" ");
    const facts = await imagesOf(`
      <img src="/private/photo.png?token=abc" alt="Photo of jane.doe@example.com" width="40" height="30">
      <img src="${GIF}" alt="${long}" width="40" height="30">
      <canvas width="20" height="20">Mail jane.doe@example.com <b>now</b></canvas>`);
    const json = JSON.stringify(facts);
    for (const text of ["private", "token", "abc", "data:image", "jane.doe"]) expect(json).not.toContain(text);
    expect(facts.images[0]!.alt).toBe("Photo of [email]");
    expect(facts.images[0]!.name).toBe("Photo of [email]");
    expect(facts.images[1]!.alt).toBe(long.slice(0, 80));
    expect(facts.images[1]!.altWords).toBe(30);
    expect(facts.images[2]!.fallback).toEqual({ text: "Mail [email] now", elements: 1 });
  });

  it("reads the author's other names: aria-label, aria-labelledby with text, title and an svg's <title>", async () => {
    const { images } = await imagesOf(`
      <span id="caption">Sales went up</span><span id="empty"></span>
      <img src="${GIF}" aria-label="Chart" width="40" height="30">
      <img src="${GIF}" aria-labelledby="caption" width="40" height="30">
      <img src="${GIF}" aria-labelledby="empty missing" width="40" height="30">
      <img src="${GIF}" title="Logo" width="40" height="30">
      <input type="image" src="${GIF}" title="Search" width="20" height="20">
      <svg width="20" height="20"><title> </title><circle cx="5" cy="5" r="4"/></svg>
      <img src="${GIF}" alt="IMG_0042.png" title="Sunset over the bay" width="40" height="30">
      <img src="${GIF}" alt="IMG_0042.png" aria-label="Sunset over the bay" width="40" height="30">`);
    expect(pick(images, "kind", "labelled", "ariaLabelled", "name")).toEqual([
      { kind: "img", labelled: true, ariaLabelled: true, name: "Chart" },
      { kind: "img", labelled: true, ariaLabelled: true, name: "Sales went up" },
      { kind: "img", labelled: false, ariaLabelled: false, name: "" },
      { kind: "img", labelled: true, ariaLabelled: false, name: "Logo" },
      { kind: "input-image", labelled: true, ariaLabelled: false, name: "Search" },
      { kind: "svg", labelled: false, ariaLabelled: false, name: "" },
      // alt comes before title in the name, so the title names nothing; aria-label comes before alt.
      { kind: "img", labelled: true, ariaLabelled: false, name: "IMG_0042.png" },
      { kind: "img", labelled: true, ariaLabelled: true, name: "Sunset over the bay" },
    ]);
  });

  it("marks hidden, presentational and explicit-role images, and reads the rendered size", async () => {
    const { images } = await imagesOf(`
      <div aria-hidden="true"><img src="${GIF}" width="10" height="10"></div>
      <img src="${GIF}" style="display: none">
      <div style="visibility: hidden"><img src="${GIF}" width="10" height="10"></div>
      <img src="${GIF}" width="0" height="10">
      <img src="${GIF}" width="0" height="0">
      <svg width="0" height="0" style="position: absolute"><symbol id="dot"><circle r="4"/></symbol></svg>
      <svg width="20" height="20" aria-hidden="true"><circle cx="5" cy="5" r="4"/></svg>
      <img src="${GIF}" role="presentation" width="10" height="10">
      <svg width="20" height="20" role="img"><circle cx="5" cy="5" r="4"/></svg>
      <img src="${GIF}" style="width: 120.5px; height: 33.333px">
      <map name="gone"><area shape="rect" coords="0,0,10,10" href="/a" alt="A"></map>
      <img src="${GIF}" usemap="#off" style="display: none"><map name="off"><area shape="rect" coords="0,0,10,10" href="/b" alt="B"></map>
      <img src="${GIF}" usemap="#flat" width="0" height="0"><map name="flat"><area shape="rect" coords="0,0,10,10" href="/c" alt="C"></map>`);
    expect(pick(images, "kind", "hidden", "presentational", "explicitImgRole", "width", "height")).toEqual([
      { kind: "img", hidden: "aria-hidden", presentational: false, explicitImgRole: false, width: 10, height: 10 },
      { kind: "img", hidden: "not-rendered", presentational: false, explicitImgRole: false, width: 0, height: 0 },
      { kind: "img", hidden: "not-rendered", presentational: false, explicitImgRole: false, width: 10, height: 10 },
      // A 0 px image is still in the tree, where a screen reader reaches it: it isn't hidden.
      { kind: "img", hidden: null, presentational: false, explicitImgRole: false, width: 0, height: 10 },
      { kind: "img", hidden: null, presentational: false, explicitImgRole: false, width: 0, height: 0 },
      { kind: "svg", hidden: null, presentational: false, explicitImgRole: false, width: 0, height: 0 },
      { kind: "svg", hidden: "aria-hidden", presentational: false, explicitImgRole: false, width: 20, height: 20 },
      { kind: "img", hidden: null, presentational: true, explicitImgRole: false, width: 10, height: 10 },
      { kind: "svg", hidden: null, presentational: false, explicitImgRole: true, width: 20, height: 20 },
      { kind: "img", hidden: null, presentational: false, explicitImgRole: false, width: 120.5, height: 33.33 },
      // An area whose map no image uses is drawn nowhere.
      { kind: "area", hidden: "not-rendered", presentational: false, explicitImgRole: false, width: 0, height: 0 },
      { kind: "img", hidden: "not-rendered", presentational: false, explicitImgRole: false, width: 0, height: 0 },
      { kind: "area", hidden: "not-rendered", presentational: false, explicitImgRole: false, width: 0, height: 0 },
      { kind: "img", hidden: null, presentational: false, explicitImgRole: false, width: 0, height: 0 },
      { kind: "area", hidden: null, presentational: false, explicitImgRole: false, width: 0, height: 0 },
    ]);
    // The 0 px images (and the image a 0 px map is drawn on) are in the tree, so a screen reader reaches them.
    expect([3, 4, 5, 13].map((at) => images[at]!.key !== undefined)).toEqual([true, true, true, true]);
  });

  it("reads the control around an image: its key, role, whether it is named and whether the images are all it shows", async () => {
    const { page, close } = await openHtml(browser, `
      <a href="/home"><img src="${GIF}" width="20" height="20"></a>
      <a href="/cart"><img src="${GIF}" width="20" height="20"><svg width="10" height="10"><circle cx="5" cy="5" r="4"/></svg></a>
      <button>Save <img src="${GIF}" width="10" height="10"></button>
      <div role="button" tabindex="0"><span><img src="${GIF}" width="20" height="20"></span></div>
      <p><img src="${GIF}" width="20" height="20"></p>`);
    try {
      const tree = await captureTree(page);
      const { images } = (await readImages(page, tree))!;
      const roleOf = (key: string | undefined) => (key === undefined ? undefined : tree.snapshot.nodes[key]!.role);
      expect(images.map((image) => image.interactive && { ...image.interactive, key: roleOf(image.interactive.key) })).toEqual([
        { key: "link", role: "link", named: false, onlyContent: true },
        { key: "link", role: "link", named: false, onlyContent: true },
        { key: "link", role: "link", named: false, onlyContent: true },
        { key: "button", role: "button", named: true, onlyContent: false },
        { key: "button", role: "button", named: false, onlyContent: true },
        undefined,
      ]);
    } finally {
      await close();
    }
  });

  it("reads images in open shadow roots", async () => {
    const { images } = await imagesOf(`<div id="host"></div><script>
      document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<img src="${GIF}" alt="Inside" width="20" height="20">';
    </script>`);
    expect(pick(images, "kind", "alt", "name")).toEqual([{ kind: "img", alt: "Inside", name: "Inside" }]);
  });

  it(`reads at most ${MAX_IMAGES} images and counts the rest`, async () => {
    const { images, imagesNotRead } = await imagesOf(Array.from({ length: MAX_IMAGES + 3 }, (_, at) => `<img src="${GIF}" alt="Image ${at}" width="4" height="4">`).join(""));
    expect(images).toHaveLength(MAX_IMAGES);
    expect(imagesNotRead).toBe(3);
    expect(images.at(-1)!.alt).toBe(`Image ${MAX_IMAGES - 1}`);
  });

  it("gives an empty group on a page with no image, and the same facts on a second read", async () => {
    expect(await imagesOf("<main><p>No pictures here.</p></main>")).toEqual({ images: [], imagesNotRead: 0 });
    const { page, close } = await openHtml(browser, `<img src="${GIF}" width="40" height="30"><a href="/x"><img src="${GIF}" alt="Next" width="20" height="20"></a>`);
    try {
      const first = await readViewFacts(page, { resampleMs: 0 });
      const second = await readViewFacts(page, { resampleMs: 0 });
      expect(first.images!.images).toHaveLength(2);
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    } finally {
      await close();
    }
  });
});
