import type { FetchLike } from "../../src/http.js";

export interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
}

/** A fetch that answers from a list of responses and records what it was asked. */
export function fakeFetch(answers: Array<{ status?: number; body?: unknown; headers?: Record<string, string> } | Error>) {
  const seen: Seen[] = [];
  const fn: FetchLike = async (url, init) => {
    const h = init.headers as Record<string, string>;
    seen.push({ url, method: init.method ?? "GET", headers: { ...h }, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const a = answers.shift();
    if (!a) throw new Error("no more fake answers");
    if (a instanceof Error) throw a;
    return new Response(a.body === undefined ? "" : JSON.stringify(a.body), { status: a.status ?? 200, headers: a.headers });
  };
  return { fn, seen };
}
