// src/core and src/sim run in the browser as well as in Node, so nothing Node-only or DOM-only may leak in.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const PURE_DIRS = ["src/core", "src/sim"];
const BANNED_MODULES = ["express", "ws", "three"];
const BANNED_IDENTIFIERS = ["document", "window", "process", "Buffer"];

function isPropertyName(node: ts.Identifier): boolean {
  const p = node.parent as ts.Node | undefined;
  if (!p) return false;
  // globalThis.process is the same reach for the host as a bare process.
  if (ts.isPropertyAccessExpression(p)) return p.name === node && p.expression.getText() !== "globalThis";
  if (ts.isQualifiedName(p)) return p.right === node;
  if (ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isMethodSignature(p) || ts.isBindingElement(p)) return p.name === node;
  return false;
}

/** Every reason this file would not run in a browser. */
export function impurities(fileName: string, text: string): string[] {
  const found: string[] = [];
  for (const spec of ts.preProcessFile(text, true, true).importedFiles) {
    const from = spec.fileName;
    if (from.startsWith("node:")) found.push(`imports ${from}`);
    else if (BANNED_MODULES.includes(from.split("/")[0] ?? "")) found.push(`imports ${from}`);
    else if (from.startsWith(".")) {
      const target = resolve(dirname(fileName), from).replaceAll("\\", "/");
      if (/\/src\/(web|server)\//.test(target)) found.push(`imports ${from}`);
    }
  }
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const walk = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && BANNED_IDENTIFIERS.includes(node.text) && !isPropertyName(node)) {
      found.push(`uses ${node.text} on line ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
    }
    node.forEachChild(walk);
  };
  walk(source);
  return found;
}

function tsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

describe("the detector", () => {
  it("flags what it is looking for", () => {
    expect(impurities("src/core/x.ts", 'import { readFileSync } from "node:fs";')).toEqual(["imports node:fs"]);
    expect(impurities("src/core/x.ts", 'import express from "express";')).toEqual(["imports express"]);
    expect(impurities("src/core/x.ts", 'import { api } from "../web/api.ts";')).toEqual(["imports ../web/api.ts"]);
    expect(impurities("src/sim/x.ts", 'import { gateway } from "../server/gateway.ts";')).toEqual(["imports ../server/gateway.ts"]);
    expect(impurities("src/core/x.ts", "const k = process.env.AUDIT_KEY;")).toEqual(["uses process on line 1"]);
    expect(impurities("src/core/x.ts", "const el = document.body;\nconst w = window;")).toEqual(["uses document on line 1", "uses window on line 2"]);
    expect(impurities("src/core/x.ts", "const b = Buffer.from([1]);")).toEqual(["uses Buffer on line 1"]);
    expect(impurities("src/core/x.ts", "const k = globalThis.process;")).toEqual(["uses process on line 1"]);
  });

  it("leaves pure code and lookalikes alone", () => {
    expect(impurities("src/core/x.ts", 'import type { Pack } from "./types.ts";\nimport yaml from "yaml";\nimport Ajv from "ajv";')).toEqual([]);
    expect(impurities("src/core/x.ts", "// the browser window and process.env are out of bounds\nconst s = \"window\";")).toEqual([]);
    expect(impurities("src/core/x.ts", "const o = { window: 1, process: 2 };\nconst n = o.window + o.process;")).toEqual([]);
    expect(impurities("src/core/x.ts", "await crypto.subtle.digest('SHA-256', new TextEncoder().encode('x'));")).toEqual([]);
  });
});

describe.each(PURE_DIRS)("%s", (dir) => {
  const files = tsFiles(dir);

  it("is scanned", () => {
    // src/sim may not exist yet; src/core always does.
    if (dir === "src/core") expect(files.length).toBeGreaterThan(0);
    else expect(files.length).toBeGreaterThanOrEqual(0);
  });

  it("imports nothing Node-only or browser-only and touches no host globals", () => {
    const bad = files.flatMap((f) => impurities(f, readFileSync(f, "utf8")).map((reason) => `${f} ${reason}`));
    expect(bad).toEqual([]);
  });
});
