// Publishing the pull-request text (github.ts) against an in-memory GitHub: the first run creates
// the comment and the next updates the same one; a marker comment by anyone else is ignored; a
// fork's pull request, a 403, an API error or no token write the same text to the job summary; and
// what is sent or written is scrubbed. The fake GitHub is in github-fake.ts.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { COMMENT_AUTHOR, eventTarget, fillCommitIds, publish, type Fetch } from "../src/github.ts";
import { PR_MARKER } from "../src/pr-text.ts";
import { API, fakeGitHub, REPO, TOKEN } from "./github-fake.ts";
import { CODE, EMAIL, LONG_TOKEN, SECRETS, URL_TOKEN } from "./secrets.ts";

const temp = mkdtempSync(join(tmpdir(), "ally-github-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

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

describe("commit ids", () => {
  const SLOT = "⟦commit abcdefghijkl⟧";

  it("puts an all-digit short id in after the scrub, which still masks the page's code", async () => {
    const github = fakeGitHub();
    const { env, summary } = job();
    const text = `### Ally AI\n\nOn the base (${SLOT}). Your code is ${CODE}.\n${PR_MARKER}\n`;
    await publish(text, { token: TOKEN, env, fetch: github.fetch, commitIds: { [SLOT]: "5986241" } });
    expect(github.comments[0]!.body).toBe(`### Ally AI\n\nOn the base (5986241). Your code is [code].\n${PR_MARKER}\n`);
    await publish(text, { env, commitIds: { [SLOT]: "5986241" } });
    expect(summary()).toContain("On the base (5986241). Your code is [code].");
  });

  it("takes only a slot of letters and a hex id, so it can't carry page text", () => {
    expect(fillCommitIds(`a ${SLOT} b ${SLOT}`, { [SLOT]: "0123abc" })).toBe("a 0123abc b 0123abc");
    expect(() => fillCommitIds("x", { [SLOT]: EMAIL })).toThrow(/hex/);
    expect(() => fillCommitIds("x", { [SLOT]: CODE.slice(0, 5) })).toThrow(/hex/);
    expect(() => fillCommitIds("x", { "Your code is": "5986241" })).toThrow(/letters/);
  });
});
