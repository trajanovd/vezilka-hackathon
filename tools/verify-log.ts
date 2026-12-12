// Checks a .jsonl audit log: hash chain, optional seal, optional episode or vla-step export.
// Usage: npx tsx tools/verify-log.ts <log.jsonl> [--seal seal.json] [--episodes out.jsonl] [--vla out.jsonl]
// The camera frames themselves are not in the log, only their SHA-256: a run that wants the
// images has to collect them through SessionDeps.frame, which is off by default.
import { readFileSync, writeFileSync } from "node:fs";
import { canonicalJson, verifyLog } from "../src/core/audit.ts";
import { exportEpisodes, exportVlaSteps } from "../src/core/episodes.ts";
import type { AuditRecord } from "../src/core/types.ts";

type Seal = { session: string; records: number; head: string; sealed_at: string; mac: string };

const hex = (b: ArrayBuffer): string => Array.from(new Uint8Array(b), (n) => n.toString(16).padStart(2, "0")).join("");

async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function flag(argv: string[], name: string): string | null {
  const i = argv.indexOf(name);
  if (i === -1) return null;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) fail(`${name} needs a file path`);
  return value;
}

const argv = process.argv.slice(2);
const sealPath = flag(argv, "--seal");
const episodesPath = flag(argv, "--episodes");
const vlaPath = flag(argv, "--vla");
const positional: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i] as string;
  if (a === "--seal" || a === "--episodes" || a === "--vla") {
    i++;
    continue;
  }
  if (a.startsWith("--")) fail(`unknown flag ${a}`);
  positional.push(a);
}
const logPath = positional[0];
if (logPath === undefined) fail("usage: verify-log.ts <log.jsonl> [--seal seal.json] [--episodes out.jsonl]");

const lines = readFileSync(logPath, "utf8").split("\n");
const records: AuditRecord[] = [];
lines.forEach((line, i) => {
  if (line.trim() === "") return;
  try {
    records.push(JSON.parse(line) as AuditRecord);
  } catch {
    fail(`line ${i + 1} is not JSON`);
  }
});

const verdict = await verifyLog(records);
if (!verdict.ok) fail(`FAIL seq ${verdict.seq}: ${verdict.reason}`);

const head = (records[records.length - 1] as AuditRecord).hash;
const session = (records[0] as AuditRecord).session;

if (sealPath !== null) {
  const secret = process.env["AUDIT_KEY"];
  if (secret === undefined || secret === "") fail("--seal needs AUDIT_KEY in the environment");
  let seal: Seal;
  try {
    seal = JSON.parse(readFileSync(sealPath, "utf8")) as Seal;
  } catch {
    fail(`${sealPath} is not JSON`);
  }
  for (const field of ["session", "records", "head", "sealed_at", "mac"] as const) {
    if (seal[field] === undefined) fail(`the seal has no ${field}`);
  }
  const mac = await hmacHex(secret, canonicalJson({ session: seal.session, records: seal.records, head: seal.head, sealed_at: seal.sealed_at }));
  if (mac !== seal.mac) fail("FAIL the seal's mac does not match AUDIT_KEY");
  if (seal.session !== session) fail(`FAIL the seal is for session ${seal.session}, the log is ${session}`);
  if (seal.records !== records.length) fail(`FAIL the seal covers ${seal.records} records, the log has ${records.length}`);
  if (seal.head !== head) fail("FAIL the seal's head is not this log's head");
  console.log(`seal ok: ${seal.records} records sealed at ${seal.sealed_at}`);
}

const writeLines = (path: string, rows: unknown[]): void => {
  writeFileSync(path, rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : ""));
};

if (episodesPath !== null) {
  const episodes = exportEpisodes(records);
  writeLines(episodesPath, episodes);
  console.log(`${episodes.length} episodes written to ${episodesPath}`);
}

if (vlaPath !== null) {
  const steps = exportVlaSteps(records);
  writeLines(vlaPath, steps);
  console.log(`${steps.length} vla steps written to ${vlaPath}`);
}

console.log(`ok: ${records.length} records, session ${session}, head ${head}`);
