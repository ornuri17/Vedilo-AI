// Publishes the pull-request text (pr-text.ts) as one comment that every run updates: it finds the
// comment by the hidden marker and the github-actions[bot] author, edits it, or creates one when
// there is none. When the comment can't be written, the same text goes to the job summary
// ($GITHUB_STEP_SUMMARY): on a fork's pull request (the token is read-only there), when the API
// answers 403, and when the API can't be reached or answers with another error, since the check's
// result comes from the comparison, not from publishing it.
//
// It calls GitHub's REST API with Node's own fetch at GITHUB_API_URL, the host the Actions runner
// names. `fetch` is injected so tests use an in-memory GitHub. The text gets the folder's scrub here
// too: this is where it leaves the machine.

import { appendFileSync, readFileSync } from "node:fs";
import { scrubReportText } from "@ally-ai/reporting";
import { capText, PR_MARKER } from "./pr-text.ts";
import { scrubDocument } from "./scrub.ts";

/** The author of the comment: the Actions app that GITHUB_TOKEN belongs to. */
export const COMMENT_AUTHOR = "github-actions[bot]";
export const DEFAULT_API_URL = "https://api.github.com";
/** Comments read at most, 100 a page, before the search gives up and creates one. */
const MAX_PAGES = 30;
const TIMEOUT_MS = 30_000;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface PublishOptions {
  /** The token that writes the comment, GITHUB_TOKEN with pull-requests: write. Without one, the text goes to the summary. */
  token?: string;
  /** GITHUB_API_URL, GITHUB_EVENT_PATH and GITHUB_STEP_SUMMARY; process.env by default. */
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: Fetch;
  /**
   * Commit ids to put in after the scrub, each by the slot that stands for it in the text (see
   * fillCommitIds). The scrub would mask an all-digit short id as a one-time code.
   */
  commitIds?: Readonly<Record<string, string>>;
}

const SLOT = /^⟦[a-z ]{8,40}⟧$/;
const COMMIT_ID = /^[0-9a-f]{7,64}$/;

/**
 * Puts each commit id in where its slot is, after the text was scrubbed. Only a slot of letters in
 * ⟦ ⟧ and a hex commit id are taken, so nothing here can carry page text or undo the scrub.
 */
export function fillCommitIds(text: string, commitIds: Readonly<Record<string, string>> = {}): string {
  let out = text;
  for (const [slot, id] of Object.entries(commitIds)) {
    if (!SLOT.test(slot) || !COMMIT_ID.test(id)) throw new Error("a commit id slot must be letters in ⟦ ⟧, and its id 7 to 64 hex digits");
    out = out.split(slot).join(id);
  }
  return out;
}

export type Published = { where: "comment"; action: "created" | "updated"; id: number } | { where: "summary"; reason: string };

/** The pull request the event is about, or why there is none to comment on. */
export type EventTarget = { ok: true; repo: string; number: number; fork: boolean } | { ok: false; reason: string };

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const record = (value: unknown): Record<string, unknown> | undefined => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);
const fullName = (repo: unknown) => {
  const name = record(repo)?.full_name;
  return typeof name === "string" ? name : undefined;
};

/** Reads the pull request from an event payload. A head repository that differs from the base, or is gone, is a fork. */
export function eventTarget(payload: unknown): EventTarget {
  const pull = record(record(payload)?.pull_request);
  if (!pull) return { ok: false, reason: "the event isn't a pull request" };
  const number = pull.number;
  const base = fullName(record(pull.base)?.repo);
  if (typeof number !== "number" || !Number.isInteger(number) || number <= 0 || !base || !REPO.test(base)) return { ok: false, reason: "the event's pull request has no number or base repository" };
  const head = fullName(record(pull.head)?.repo);
  return { ok: true, repo: base, number, fork: head !== base };
}

function readEvent(path: string | undefined): EventTarget {
  if (!path) return { ok: false, reason: "GITHUB_EVENT_PATH isn't set" };
  try {
    return eventTarget(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    return { ok: false, reason: `the event payload can't be read (${scrubReportText((error as Error).message)})` };
  }
}

/** An API answer that wasn't 2xx. The response body is GitHub's, so only the status is kept. */
class ApiError extends Error {
  readonly status: number;
  constructor(status: number, what: string) {
    super(`${what} answered ${status}`);
    this.status = status;
  }
}

interface Comment {
  id: number;
  body: string;
  login: string;
}

function client(api: string, token: string, fetcher: Fetch) {
  const call = async (method: string, path: string, what: string, body?: unknown): Promise<unknown> => {
    const response = await fetcher(`${api}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "ally-ai",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new ApiError(response.status, what);
    return response.json();
  };
  const comment = (value: unknown): Comment | undefined => {
    const item = record(value);
    const login = record(item?.user)?.login;
    return item && typeof item.id === "number" && typeof login === "string" ? { id: item.id, body: typeof item.body === "string" ? item.body : "", login } : undefined;
  };
  return {
    async comments(repo: string, number: number): Promise<Comment[]> {
      const all: Comment[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const items = await call("GET", `/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`, "listing the comments");
        if (!Array.isArray(items)) throw new Error("listing the comments didn't answer with a list");
        for (const item of items) {
          const parsed = comment(item);
          if (parsed) all.push(parsed);
        }
        if (items.length < 100) break;
      }
      return all;
    },
    async create(repo: string, number: number, body: string): Promise<number> {
      const created = comment(await call("POST", `/repos/${repo}/issues/${number}/comments`, "creating the comment", { body }));
      if (!created) throw new Error("creating the comment didn't answer with a comment");
      return created.id;
    },
    async update(repo: string, id: number, body: string): Promise<void> {
      await call("PATCH", `/repos/${repo}/issues/comments/${id}`, "updating the comment", { body });
    },
  };
}

/** Our comment: the first one by the Actions bot that holds the marker. A marker in anyone else's comment is ignored. */
export function ownComment(comments: readonly Comment[]): Comment | undefined {
  return comments.find((comment) => comment.login === COMMENT_AUTHOR && comment.body.includes(PR_MARKER));
}

/** The text as it is published: scrubbed, commit ids put in, capped. */
export function publishedText(text: string, commitIds?: Readonly<Record<string, string>>): string {
  return capText(fillCommitIds(scrubDocument(text), commitIds));
}

function writeSummary(path: string | undefined, text: string, reason: string): Published {
  if (!path) throw new Error(`the text can't be published: ${reason}, and GITHUB_STEP_SUMMARY isn't set`);
  appendFileSync(path, text);
  return { where: "summary", reason };
}

/**
 * Publishes the text as the pull request's one Ally AI comment, or to the job summary when it can't
 * (a fork's pull request, a 403, no token, any other API failure). Throws only when neither works.
 */
export async function publish(text: string, options: PublishOptions = {}): Promise<Published> {
  const env = options.env ?? process.env;
  const body = publishedText(text, options.commitIds);
  const summary = (reason: string) => writeSummary(env.GITHUB_STEP_SUMMARY, body, reason);

  const target = readEvent(env.GITHUB_EVENT_PATH);
  if (!target.ok) return summary(target.reason);
  if (target.fork) return summary("the pull request comes from a fork, where the token can't write comments");
  if (!options.token) return summary("no token to write the comment with");

  const api = (env.GITHUB_API_URL || DEFAULT_API_URL).replace(/\/+$/, "");
  const github = client(api, options.token, options.fetch ?? fetch);
  try {
    const own = ownComment(await github.comments(target.repo, target.number));
    if (own) {
      await github.update(target.repo, own.id, body);
      return { where: "comment", action: "updated", id: own.id };
    }
    return { where: "comment", action: "created", id: await github.create(target.repo, target.number, body) };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return summary(`the token may not write comments here (${error.message})`);
    return summary(`the comment couldn't be written (${scrubReportText((error as Error).message)})`);
  }
}
