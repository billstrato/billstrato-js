import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// routes.json lists every route a secret key may call (sdks/scripts/routes.py). Refresh it after API changes.
const routes = JSON.parse(readFileSync(new URL("../routes.json", import.meta.url), "utf8")) as { method: string; path: string; fields: { name: string; required: boolean }[] }[];
const server = readFileSync(new URL("../../src/server.ts", import.meta.url), "utf8");

describe("API coverage", () => {
  it("wraps every route a secret key may call", () => {
    const missing = routes.filter((r) => !server.includes(`"${r.path}"`)).map((r) => `${r.method} ${r.path}`);
    expect(missing).toEqual([]);
  });

  it("sends the field names the API expects", () => {
    const wrong: string[] = [];
    for (const r of routes.filter((x) => x.method === "POST")) {
      const at = server.indexOf(`"${r.path}"`);
      const call = server.slice(at, server.indexOf(");", at) + 2);
      // Calls that spread a typed input pass the API's own field names through.
      if (call.includes("...p")) continue;
      for (const f of r.fields.filter((x) => x.required && x.name !== "project_uuid" && x.name !== "environment")) {
        if (!new RegExp(String.raw`\b${f.name}\b`).test(call)) wrong.push(`${r.path}: ${f.name}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
