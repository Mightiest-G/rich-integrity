#!/usr/bin/env node
/** Round 22: live build-tag check without a browser. Walks live
 * HTML -> entry chunks -> lazy chunks and asserts the round tag
 * baked into the live bundle equals src/game/build.ts, so a stale
 * Pages deploy fails from any shell. Read-only GETs. Third pass:
 * crawl every reachable chunk (cap 64) and collect ALL tags — an
 * early stop on the first tag found could miss a stale lazy chunk
 * carrying a different one. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const TAG_RE = /round\d+/g;
export function tagsIn(text) {
  return [...new Set(String(text).match(TAG_RE) ?? [])];
}
export function chunkRefs(html) {
  return [...new Set(String(html).match(/\/assets\/[A-Za-z0-9_.-]+\.js/g) ?? [])];
}
export function lazyRefs(js) {
  return [...new Set(String(js).match(/[A-Za-z][A-Za-z0-9_-]{2,}\.js/g) ?? [])]
    .filter((f) => !f.endsWith(".test.js"));
}

async function get(url) {
  const r = await fetch(url, { headers: { "cache-control": "no-cache" } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.text();
}

export async function liveTag(base) {
  const html = await get(base.replace(/\/$/, "") + "/");
  const seen = new Set();
  const queue = chunkRefs(html);
  const found = new Set(tagsIn(html));
  while (queue.length && seen.size < 64) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    const js = await get(new URL(path, base).href).catch(() => "");
    for (const t of tagsIn(js)) found.add(t);
    for (const f of lazyRefs(js)) queue.push("/assets/" + f);
  }
  return { tags: [...found], chunksChecked: seen.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
  const expected = readFileSync(join(ROOT, "src/game/build.ts"), "utf8")
    .match(/BUILD_TAG = "([^"]+)"/)?.[1] ?? "";
  const base = process.env.RI_LIVE_URL ?? "https://rich-integrity.pages.dev";
  const { tags, chunksChecked } = await liveTag(base);
  const ok = tags.length === 1 && tags[0] === expected;
  console.log(`${ok ? "ok" : "FAIL"} - live build tag ${tags.join(",") || "none"} == build.ts ${expected} (${chunksChecked} chunks, ${base})`);
  process.exit(ok ? 0 : 1);
}
