// The images of a view, for 1.1.1 and the 1.4.5 candidates (decision #191, wave 2 card 1; the group was
// declared by decision #190). Read by capture/src/images.ts in the top document and its open shadow
// roots. Never an image's source: whether `alt` is a file name is worked out in the page, and only the
// answer is kept. Every text is scrubbed and cut to 80 characters.

/**
 * What kind of image it is, from its markup:
 * - img: an `<img>` element (whatever its role);
 * - input-image: an `<input type=image>`, an image that is a button;
 * - area: an `<area>` of an image map, a link or region drawn on another image (in the tree, a link with no box);
 * - svg: an outermost `<svg>` element;
 * - canvas: a `<canvas>` element;
 * - role-img: any other element with role `img` (or `image`).
 */
export type ImageKind = "img" | "input-image" | "area" | "svg" | "canvas" | "role-img";

/** Why an image isn't shown to anyone, or null when it is. */
export type ImageHidden =
  /** It or an ancestor has aria-hidden="true". */
  | "aria-hidden"
  /**
   * It has no box (`display: none`, or in such an ancestor) or is `visibility: hidden`; an area, when no
   * image uses its map or that image isn't rendered. A 0 px image is rendered: Chromium keeps it in the tree.
   */
  | "not-rendered";

/** The nearest link, button or other control around an image, which its alternative names. */
export interface ImageAncestorFacts {
  /** Its key in the tree; absent when it isn't in the tree. */
  key?: string;
  /** Its role, from a fixed list: link, button, menuitem, tab, option, checkbox, radio, switch or treeitem. */
  role: string;
  /** Its computed accessible name in the tree isn't empty. False when it isn't in the tree. */
  named: boolean;
  /** No text and no other element with content is inside it beside its images: the images are all it shows. */
  onlyContent: boolean;
}

/** One image of the view. */
export interface ImageFacts {
  kind: ImageKind;
  /** Its key in the view's tree; absent when it isn't in the tree (an `alt=""` image is left out of it). */
  key?: string;
  /** Its computed accessible name in the tree, scrubbed and cut to 80 characters; "" when it has none or isn't in the tree. For an image input, Chromium gives "Submit" when the author gave nothing: see `labelled` and `alt`. */
  name: string;
  /**
   * The `alt` attribute, whitespace collapsed and trimmed, scrubbed and cut to 80 characters; null when
   * there is none. "" for `alt=""`, and " " for an `alt` of spaces only, which Chromium doesn't treat
   * as empty. Kept for img, input-image and area only.
   */
  alt: string | null;
  /** How many words `alt` has (runs of non-space characters), counted before it is cut. 0 when there is no `alt`. */
  altWords: number;
  /** `alt` is a file name: one word ending in an image file extension, or the same as the last part of the image's source path when that part has an extension. */
  altIsFileName: boolean;
  /** An author-given name other than `alt`: aria-labelledby pointing to text, aria-label or title that isn't blank, or (svg) a `<title>` child with text. */
  labelled: boolean;
  /** Named by aria-labelledby pointing to text or by aria-label that isn't blank: the only names that come before `alt` in the name computation. A title doesn't. */
  ariaLabelled: boolean;
  /** Its role is none or presentation (the first token of `role`). */
  presentational: boolean;
  /** It has role img (or image) written in its `role` attribute. */
  explicitImgRole: boolean;
  hidden: ImageHidden | null;
  /** Its rendered size in CSS pixels, to two decimals. An area: the size of the image it is drawn on. */
  width: number;
  height: number;
  /** The nearest link, button or other control around it, when there is one. */
  interactive?: ImageAncestorFacts;
  /** A canvas's fallback content: its text (scrubbed, cut to 80 characters) and how many elements it holds. */
  fallback?: { text: string; elements: number };
}

/** The view's images of every kind (`img`, `role=img`, image input, `area`, `svg`, `canvas`), in document order. */
export interface ImagesFacts {
  images: ImageFacts[];
  /** How many images were past the limit and not read. */
  imagesNotRead: number;
}
