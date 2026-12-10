import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Core must stay runnable in the browser (demo) and in Node (backend): no UI framework, no Node built-ins,
// no database client, no browser globals. demo-data/ is included: it is plain data built from the same rules.
const SRC = join(import.meta.dirname, "..", "src");
const FORBIDDEN_IMPORT = /from\s+["'](react|react-dom|next(\/.*)?|pg|kysely|node:[a-z]+|fs|path|http|https)["']/;
const FORBIDDEN_GLOBAL = /\b(window|document|localStorage|sessionStorage)\.[a-z]/;
// Comments and string literals may mention these words (product copy says "tent with window."), so strip them first.
const code = (text: string) => text.replace(/\/\/.*$/gm, "").replace(/"(?:[^"\\\n]|\\.)*"/g, '""');

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });

describe("core purity", () => {
  it.each(files(SRC).map((f) => [relative(SRC, f), f]))("%s imports nothing platform-specific", (_name, file) => {
    const text = readFileSync(file, "utf8");
    expect(text).not.toMatch(FORBIDDEN_IMPORT);
    expect(code(text)).not.toMatch(FORBIDDEN_GLOBAL);
  });
});
