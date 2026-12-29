// Templates (decision 0043, point 4; decision 0053): the fetched pages of a site grouped by their
// structure, so each template's first page in crawl order gets the full plan and the others only the
// view-only rules (decision 0043, point 5).
//
//   - A page's structure (`pageStructure`) is read from the tree the crawl already captured: its
//     landmarks, its headings' levels and its controls' roles, each placed in the role path of its
//     landmark ancestors. It holds no name, text or URL: a landmark's name is read only to know
//     whether a region or form is a landmark at all, as ARIA says.
//   - Its fingerprint (`fingerprintOf`) has three parts: the landmark skeleton, the set of control
//     roles in each landmark, and the heading outline as a set of features (the levels in each
//     landmark, the first level and each change of level in document order).
//   - A page joins a template when its skeleton is the representative's, every control role it has in
//     a landmark the representative has there too, and their outlines' similarity (Jaccard) is at
//     least HEADING_SIMILARITY_THRESHOLD. Of the templates it could join it joins the most similar,
//     the earliest on a tie; when it can join none it starts a new one and is its representative.
//
// The skeleton and the controls come from a template's code, so they must match; the headings in a
// page's content vary with what an author wrote, so they only need to be close. Grouping is
// deterministic: the same structures in the same order give the same templates.

import { INTERACTIVE_ROLES, isLandmark, normalizeLabel } from "@ally-ai/capture";
import type { A11ySnapshot, SitePage, SiteTemplate } from "@ally-ai/shared";

/** The least heading-outline similarity at which a page joins a template (decision 0053). */
export const HEADING_SIMILARITY_THRESHOLD = 0.8;

/** The region of a node in no landmark. */
const NO_LANDMARK = "document";
/** The level ARIA gives a heading that states none. */
const DEFAULT_HEADING_LEVEL = 2;

/** A page's structure, with no name, text or URL. Every region is a role path such as "banner/navigation". */
export interface PageStructure {
  /** Each landmark in document order, as the role path of its landmark ancestors and itself. */
  landmarks: string[];
  /** Each heading in document order: its level and the landmark it is in ("document" in none). */
  headings: { region: string; level: number }[];
  /** Each control in document order: its role and the landmark it is in ("document" in none). */
  controls: { region: string; role: string }[];
}

/** Reads a page's structure from its snapshot: landmarks, heading levels and control roles only. */
export function pageStructure(snapshot: A11ySnapshot): PageStructure {
  const regionOf = new Map<string, string>();
  const structure: PageStructure = { landmarks: [], headings: [], controls: [] };
  // `order` is document order, so a node's parent comes before it.
  for (const key of snapshot.order) {
    const node = snapshot.nodes[key];
    if (!node) continue;
    const parentRegion = (node.parent !== undefined && regionOf.get(node.parent)) || NO_LANDMARK;
    let region = parentRegion;
    if (isLandmark(node.role, normalizeLabel(node.name, false) !== "")) {
      region = parentRegion === NO_LANDMARK ? node.role : `${parentRegion}/${node.role}`;
      structure.landmarks.push(region);
    }
    regionOf.set(key, region);
    if (node.role === "heading") structure.headings.push({ region, level: node.level ?? DEFAULT_HEADING_LEVEL });
    else if (INTERACTIVE_ROLES.has(node.role)) structure.controls.push({ region, role: node.role });
  }
  return structure;
}

/** What grouping compares: built from a structure alone, so it holds no name, text or URL either. */
export interface TemplateFingerprint {
  /** Every landmark's role path in document order, joined by spaces. */
  skeleton: string;
  /** Each control role in each landmark, once, as "region|role", sorted. */
  controls: string[];
  /**
   * The heading outline, sorted: each level in each landmark once ("main|h2"), the first level
   * ("^h1"), and each change of level in document order ("h1>h2"). A level repeated after itself is
   * one, so a list of 3 or 30 sections of one outline gives the same features.
   */
  outline: string[];
}

export function fingerprintOf(structure: PageStructure): TemplateFingerprint {
  const outline = new Set<string>();
  let previous: number | undefined;
  for (const { region, level } of structure.headings) {
    outline.add(`${region}|h${level}`);
    if (previous === undefined) outline.add(`^h${level}`);
    else if (previous !== level) outline.add(`h${previous}>h${level}`);
    previous = level;
  }
  return {
    skeleton: structure.landmarks.join(" "),
    controls: [...new Set(structure.controls.map(({ region, role }) => `${region}|${role}`))].sort(),
    outline: [...outline].sort(),
  };
}

/** The Jaccard similarity of two sets: what they share over what either has; 1 for two empty sets. */
function jaccard(a: readonly string[], b: readonly string[]): number {
  const left = new Set(a);
  const right = new Set(b);
  let shared = 0;
  for (const item of left) if (right.has(item)) shared++;
  const either = left.size + right.size - shared;
  return either === 0 ? 1 : shared / either;
}

/**
 * How close a page is to a template's representative: their heading-outline similarity, or undefined
 * when the page can't join it (another skeleton, a control role the representative lacks in that
 * landmark, or an outline below the threshold).
 */
export function templateSimilarity(page: TemplateFingerprint, representative: TemplateFingerprint): number | undefined {
  if (page.skeleton !== representative.skeleton) return undefined;
  const covered = new Set(representative.controls);
  if (!page.controls.every((control) => covered.has(control))) return undefined;
  const similarity = jaccard(page.outline, representative.outline);
  return similarity >= HEADING_SIMILARITY_THRESHOLD ? similarity : undefined;
}

/**
 * Groups the fetched pages, in crawl order, into templates, and sets each fetched page's `template`;
 * a page not fetched gets none. A template's id is "t1", "t2"… in the order the templates start, and
 * its representative is its first page in crawl order. `structures` holds each fetched page's
 * structure by page id (the crawl's `structures`); a fetched page without one is an error.
 */
export function groupTemplates(pages: SitePage[], structures: Readonly<Record<string, PageStructure>>): SiteTemplate[] {
  const groups: { template: SiteTemplate; fingerprint: TemplateFingerprint }[] = [];
  for (const page of pages) {
    if (!page.fetched) {
      delete page.template;
      continue;
    }
    if (!Object.hasOwn(structures, page.id)) throw new Error(`groupTemplates: the fetched page ${page.id} has no structure`);
    const fingerprint = fingerprintOf(structures[page.id]!);
    let joined: (typeof groups)[number] | undefined;
    let best = -1;
    for (const group of groups) {
      const similarity = templateSimilarity(fingerprint, group.fingerprint);
      // Strictly greater, so the earliest template wins a tie.
      if (similarity !== undefined && similarity > best) {
        joined = group;
        best = similarity;
      }
    }
    if (!joined) {
      joined = { template: { id: `t${groups.length + 1}`, representative: page.id }, fingerprint };
      groups.push(joined);
    }
    page.template = joined.template.id;
  }
  return groups.map((group) => group.template);
}
