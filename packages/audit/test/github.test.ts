// Publishing the pull-request text (github.ts) against an in-memory GitHub: the first run creates
// the comment and the next updates the same one; a marker comment by anyone else is ignored; a
// fork's pull request, a 403, an API error or no token write the same text to the job summary; and
// what is sent or written is scrubbed. The fake answers in the REST API's shapes: a list of issue
// comments with `user.login`, 201 with the comment for a create, 200 for an edit, and a 403 body
// with only `message`, `documentation_url` and `status`.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { COMMENT_AUTHOR, eventTarget, publish, type Fetch } from "../src/github.ts";
import { PR_MARKER } from "../src/pr-text.ts";
import { CODE, EMAIL, LONG_TOKEN, SECRETS, URL_TOKEN } from "./secrets.ts";

const temp = mkdtempSync(join(tmpdir(), "ally-github-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const API = "https://api.github.test";
const REPO = "acme/shop";
const TOKEN = "fake-token-for-the-test";

interface StoredComment {
  id: number;
  body: string;
  login: string;
}

interface Sent {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

/** A GitHub that holds one pull request's comments, answering like the REST API. */
function fakeGitHub(options: { comments?: StoredComment[]; deny?: boolean; fail?: number } = {}) {
  const comments = [...(options.comments ?? [])];
  const sent: Sent[] = [];
  let nextId = 9000;
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json; charset=utf-8" } });
  const shape = (comment: StoredComment) => ({
    id: comment.id,
    node_id: `IC_${comment.id}`,
    url: `${API}/repos/${REPO}/issues/comments/${comment.id}`,
    html_url: `https://github.test/${REPO}/pull/7#issuecomment-${comment.id}`,
    body: comment.body,
    user: { login: comment.login, id: 41898282, type: comment.login.endsWith("[bot]") ? "Bot" : "User" },
    created_at: "2026-12-28T10:00:00Z",
    updated_at: "2026-12-28T10:00:00Z",
    author_association: "NONE",
  });
  const fetch: Fetch = async (url, init) => {
    const method = init.method ?? "GET";
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([name, value]) => [name.toLowerCase(), value]));
    sent.push({ method, url, headers, ...(typeof init.body === "string" ? { body: init.body } : {}) });
    if (headers.authorization !== `Bearer ${TOKEN}`) return json(401, { message: "Bad credentials", documentation_url: "https://docs.github.com/rest", status: "401" });
    if (options.fail) return json(options.fail, { message: "Server Error", status: String(options.fail) });
    const { pathname, searchParams } = new URL(url);
    const list = pathname.match(/^\/repos\/acme\/shop\/issues\/7\/comments$/);
    const one = pathname.match(/^\/repos\/acme\/shop\/issues\/comments\/(\d+)$/);
    if (list && method === "GET") {
      const perPage = Number(searchParams.get("per_page") ?? 30);
      const page = Number(searchParams.get("page") ?? 1);
      return json(200, comments.slice((page - 1) * perPage, page * perPage).map(shape));
    }
    const denied = () => json(403, { message: "Resource not accessible by integration", documentation_url: "https://docs.github.com/rest/issues/comments", status: "403" });
    if (list && method === "POST") {
      if (options.deny) return denied();
      const comment = { id: ++nextId, body: JSON.parse(init.body as string).body, login: COMMENT_AUTHOR };
      comments.push(comment);
      return json(201, shape(comment));
    }
    if (one && method === "PATCH") {
      if (options.deny) return denied();
      const comment = comments.find((item) => item.id === Number(one[1]));
      if (!comment) return json(404, { message: "Not Found", status: "404" });
      comment.body = JSON.parse(init.body as string).body;
      return json(200, shape(comment));
    }
    return json(404, { message: "Not Found", status: "404" });
  };
  return { fetch, comments, sent };
}

let events = 0;
/** The env of an Actions job on pull request 7, with the event payload and the summary file written for the test. */
function job(options: { fork?: boolean; headGone?: boolean; event?: unknown } = {}) {
  const base = { full_name: REPO, fork: false };
  const head = options.headGone ? null : options.fork ? { full_name: "stranger/shop", fork: true } : base;
  const payload = options.event ?? { action: "synchronize", number: 7, pull_request: { number: 7, head: { ref: "feature", repo: head }, base: { ref: "main", repo: base } }, repository: base };
  const event = join(temp, `event-${++events}.json`);
  const summary = join(temp, `summary-${events}.md`);
  writeFileSync(event, JSON.stringify(payload));
  writeFileSync(summary, "");
  return { env: { GITHUB_API_URL: API, GITHUB_EVENT_PATH: event, GITHUB_STEP_SUMMARY: summary }, summary: () => readFileSync(summary, "utf8") };
}

const text = (run: number) => `### Ally AI: run ${run}\n\n${PR_MARKER}\n`;

describe("publish", () => {
  it("creates the comment, then updates the same one", async () => {
    const github = fakeGitHub({ comments: [{ id: 1, body: "Looks good to me", login: "octocat" }] });
    const { env, summary } = job();
    const first = await publish(text(1), { token: TOKEN, env, fetch: github.fetch });
    expect(first).toEqual({ where: "comment", action: "created", id: 9001 });
    const second = await publish(text(2), { token: TOKEN, env, fetch: github.fetch });
    expect(second).toEqual({ where: "comment", action: "updated", id: 9001 });
    expect(github.comments).toEqual([
      { id: 1, body: "Looks good to me", login: "octocat" },
      { id: 9001, body: text(2), login: COMMENT_AUTHOR },
    ]);
    expect(summary()).toBe("");
    expect(github.sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${API}/repos/${REPO}/issues/7/comments?per_page=100&page=1`,
      `POST ${API}/repos/${REPO}/issues/7/comments`,
      `GET ${API}/repos/${REPO}/issues/7/comments?per_page=100&page=1`,
      `PATCH ${API}/repos/${REPO}/issues/comments/9001`,
    ]);
    for (const request of github.sent) {
      expect(request.headers.accept).toBe("application/vnd.github+json");
      expect(request.headers["x-github-api-version"]).toBe("2022-11-28");
    }
  });

  it("ignores a comment with the marker by another author", async () => {
    const forged = { id: 5, body: `I copied it ${PR_MARKER}`, login: "mallory" };
    const human = { id: 6, body: PR_MARKER, login: "github-actions" };
    const github = fakeGitHub({ comments: [forged, human] });
    const result = await publish(text(1), { token: TOKEN, env: job().env, fetch: github.fetch });
    expect(result).toEqual({ where: "comment", action: "created", id: 9001 });
    expect(github.comments.slice(0, 2)).toEqual([forged, human]);
    expect(github.sent.some((request) => request.method === "PATCH")).toBe(false);
  });

  it("ignores the bot's other comments, and finds its own past the first page", async () => {
    const others = Array.from({ length: 130 }, (_item, index) => ({ id: index + 1, body: `deploy preview ${index}`, login: COMMENT_AUTHOR }));
    const github = fakeGitHub({ comments: [...others, { id: 500, body: text(0), login: COMMENT_AUTHOR }] });
    const result = await publish(text(1), { token: TOKEN, env: job().env, fetch: github.fetch });
    expect(result).toEqual({ where: "comment", action: "updated", id: 500 });
    expect(github.sent.filter((request) => request.method === "GET").map((request) => new URL(request.url).searchParams.get("page"))).toEqual(["1", "2"]);
    expect(github.comments.filter((comment) => comment.body === text(1)).map((comment) => comment.id)).toEqual([500]);
  });

  it("writes the same text to the job summary on a fork's pull request, without calling the API", async () => {
    for (const options of [{ fork: true }, { headGone: true }]) {
      const github = fakeGitHub();
      const { env, summary } = job(options);
      const result = await publish(text(1), { token: TOKEN, env, fetch: github.fetch });
      expect(result).toEqual({ where: "summary", reason: "the pull request comes from a fork, where the token can't write comments" });
      expect(summary()).toBe(text(1));
      expect(github.sent).toEqual([]);
    }
  });

  it("writes the same text to the job summary when the API answers 403", async () => {
    const github = fakeGitHub({ deny: true });
    const { env, summary } = job();
    const result = await publish(text(1), { token: TOKEN, env, fetch: github.fetch });
    expect(result).toEqual({ where: "summary", reason: "the token may not write comments here (creating the comment answered 403)" });
    expect(summary()).toBe(text(1));
    expect(github.comments).toEqual([]);
  });

  it("falls back to the summary on another API error, a network error, no token, or an event that isn't a pull request", async () => {
    const cases: { options: Parameters<typeof publish>[1]; reason: string }[] = [
      { options: { token: TOKEN, fetch: fakeGitHub({ fail: 502 }).fetch }, reason: "the comment couldn't be written (listing the comments answered 502)" },
      { options: { token: TOKEN, fetch: () => Promise.reject(new TypeError("fetch failed")) }, reason: "the comment couldn't be written (fetch failed)" },
      { options: { fetch: fakeGitHub().fetch }, reason: "no token to write the comment with" },
    ];
    for (const { options, reason } of cases) {
      const { env, summary } = job();
      expect(await publish(text(1), { ...options, env })).toEqual({ where: "summary", reason });
      expect(summary()).toBe(text(1));
    }
    const push = job({ event: { ref: "refs/heads/main", repository: { full_name: REPO } } });
    expect(await publish(text(1), { token: TOKEN, env: push.env, fetch: fakeGitHub().fetch })).toEqual({ where: "summary", reason: "the event isn't a pull request" });
    expect(push.summary()).toBe(text(1));
  });

  it("throws when neither the comment nor the summary can be written", async () => {
    const { env } = job({ fork: true });
    await expect(publish(text(1), { token: TOKEN, env: { ...env, GITHUB_STEP_SUMMARY: undefined }, fetch: fakeGitHub().fetch })).rejects.toThrow(/GITHUB_STEP_SUMMARY isn't set/);
  });

  it("uses GitHub's API host when the runner names none", async () => {
    const urls: string[] = [];
    const fetch: Fetch = async (url) => {
      urls.push(url);
      return new Response("[]", { status: 200 });
    };
    const { env } = job();
    await publish(text(1), { token: TOKEN, env: { ...env, GITHUB_API_URL: undefined }, fetch }).catch(() => undefined);
    expect(urls[0]).toBe(`https://api.github.com/repos/${REPO}/issues/7/comments?per_page=100&page=1`);
  });
});

describe("eventTarget", () => {
  it("reads the pull request and refuses a payload without one", () => {
    const repo = { full_name: REPO };
    expect(eventTarget({ pull_request: { number: 7, head: { repo }, base: { repo } } })).toEqual({ ok: true, repo: REPO, number: 7, fork: false });
    expect(eventTarget({ pull_request: { number: 7, head: { repo: { full_name: "x/y" } }, base: { repo } } })).toMatchObject({ ok: true, fork: true });
    expect(eventTarget({ pull_request: { number: "7", head: { repo }, base: { repo } } })).toEqual({ ok: false, reason: "the event's pull request has no number or base repository" });
    expect(eventTarget({ pull_request: { number: 7, head: { repo }, base: { repo: { full_name: "../../x" } } } })).toMatchObject({ ok: false });
    expect(eventTarget(null)).toEqual({ ok: false, reason: "the event isn't a pull request" });
  });
});

describe("nothing secret is sent or written", () => {
  // The text pr-text.ts makes is scrubbed already; publish scrubs it again where it leaves.
  const leaky = `### Ally AI\n\nsent to ${EMAIL}. Your code is ${CODE}. Then /next?token=${URL_TOKEN}, ${LONG_TOKEN}\n\n${PR_MARKER}\n`;

  it("scrubs the comment it sends", async () => {
    const github = fakeGitHub();
    await publish(leaky, { token: TOKEN, env: job().env, fetch: github.fetch });
    const bodies = github.sent.map((request) => request.body ?? "").join("\n");
    expect(bodies).toContain("[email]");
    for (const secret of SECRETS) expect(bodies.includes(secret), secret).toBe(false);
    expect(github.comments[0]!.body).toContain("token=[removed]");
  });

  it("scrubs the summary it writes", async () => {
    const { env, summary } = job({ fork: true });
    await publish(leaky, { token: TOKEN, env, fetch: fakeGitHub().fetch });
    expect(summary()).toContain("[code]");
    for (const secret of SECRETS) expect(summary().includes(secret), secret).toBe(false);
  });
});
