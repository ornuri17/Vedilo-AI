// An in-memory GitHub that holds pull request 7's comments in acme/shop and answers in the REST
// API's shapes: a list of issue comments with `user.login`, 201 with the comment for a create, 200
// for an edit, and a 403 body with only `message`, `documentation_url` and `status`. Shared by
// github.test.ts and action.browser.test.ts.

import { COMMENT_AUTHOR, type Fetch } from "../src/github.ts";

export const API = "https://api.github.test";
export const REPO = "acme/shop";
export const TOKEN = "fake-token-for-the-test";

export interface StoredComment {
  id: number;
  body: string;
  login: string;
}

export interface Sent {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

/** A GitHub that holds one pull request's comments, answering like the REST API. */
export function fakeGitHub(options: { comments?: StoredComment[]; deny?: boolean; fail?: number } = {}) {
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
