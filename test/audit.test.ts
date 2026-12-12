import { createHmac } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AuditRecord, Event } from "../src/core/types.ts";
import { ZERO_HASH, canonicalJson, createAuditLog, sha256Hex, verifyLog } from "../src/core/audit.ts";

const SESSION = "s_test01";

const start = (): Event => ({
  seq: 0,
  ts: "2026-12-12T15:00:00.000Z",
  session: SESSION,
  type: "session.start",
  data: { pack: { id: "classroom-rover", version: "0.1.0", sha256: "ab".repeat(32) }, driver: "sim", framework: "0.1.0" },
});

const say = (seq: number, text: string): Event => ({
  seq,
  ts: `2026-12-12T15:00:${String(seq).padStart(2, "0")}.000Z`,
  session: SESSION,
  type: "say",
  data: { text },
});

async function filled(texts: string[]): Promise<AuditRecord[]> {
  const log = createAuditLog();
  log.append(start());
  texts.forEach((text, i) => log.append(say(i + 1, text)));
  return log.records();
}

/** What a .jsonl file round trip does to the records. */
const reread = (rs: AuditRecord[]): AuditRecord[] => rs.map((r) => JSON.parse(JSON.stringify(r)) as AuditRecord);

describe("canonicalJson", () => {
  it("does not depend on key order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalJson({ a: { c: 3, d: 2 }, b: 1 })).toBe(canonicalJson({ b: 1, a: { d: 2, c: 3 } }));
  });

  it("keeps array order and drops undefined properties", () => {
    expect(canonicalJson([3, 1, 2])).toBe("[3,1,2]");
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(canonicalJson([1, undefined, 2])).toBe("[1,null,2]");
    const sparse = [1, 2];
    delete sparse[0];
    expect(canonicalJson(sparse)).toBe("[null,2]");
  });

  it("writes Macedonian text as JSON does", () => {
    const s = "Однеси ја црвената коцка во зелената зона.";
    expect(canonicalJson({ text: s })).toBe(JSON.stringify({ text: s }));
    expect(JSON.parse(canonicalJson({ text: s }))).toEqual({ text: s });
  });

  it("throws on anything a verifier could not reproduce", () => {
    expect(() => canonicalJson({ n: NaN })).toThrow(/NaN/);
    expect(() => canonicalJson({ n: Infinity })).toThrow(/Infinity/);
    expect(() => canonicalJson({ f: () => 1 })).toThrow(/function/);
    expect(() => canonicalJson(undefined)).toThrow();
    const cycle: Record<string, unknown> = {};
    cycle["self"] = cycle;
    expect(() => canonicalJson(cycle)).toThrow(/cycle/);
  });
});

describe("sha256Hex", () => {
  it("matches the known vectors", async () => {
    expect(await sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(await sha256Hex("abc"));
  });
});

describe("createAuditLog", () => {
  it("starts empty with 64 zeros", async () => {
    const log = createAuditLog();
    expect(await log.head()).toEqual({ records: 0, head: ZERO_HASH });
    expect(await log.records()).toEqual([]);
  });

  it("refuses telemetry", () => {
    const log = createAuditLog();
    log.append(start());
    expect(() =>
      log.append({ seq: 1, ts: "2026-12-12T15:00:01.000Z", session: SESSION, type: "telemetry", data: { pose: null, sensors: {} } }),
    ).toThrow(/telemetry/);
  });

  it("spends no seq on data it cannot hash", async () => {
    const log = createAuditLog();
    log.append(start());
    const bad: Event = { seq: 1, ts: "2026-12-12T15:00:01.000Z", session: SESSION, type: "say", data: { text: "x" } };
    (bad.data as { text: unknown }).text = Infinity;
    expect(() => log.append(bad)).toThrow(/Infinity/);
    log.append(say(1, "следно"));
    const records = await log.records();
    expect(records.map((r) => r.seq)).toEqual([0, 1]);
    expect(await verifyLog(records)).toEqual({ ok: true });
  });

  it("refuses an out-of-order seq", () => {
    const log = createAuditLog();
    log.append(start());
    expect(() => log.append(say(2, "скок"))).toThrow(/expected 1/);
  });

  it("chains 200 appends made without awaiting", async () => {
    const log = createAuditLog();
    log.append(start());
    for (let i = 1; i <= 200; i++) log.append(say(i, `чекор ${i}`));
    const records = await log.records();
    expect(records).toHaveLength(201);
    expect(records.map((r) => r.seq)).toEqual([...Array(201).keys()]);
    expect(await verifyLog(records)).toEqual({ ok: true });
    const head = await log.head();
    expect(head).toEqual({ records: 201, head: records[200]?.hash });
  });

  it("is not changed by mutating the event data afterwards", async () => {
    const log = createAuditLog();
    log.append(start());
    const e = say(1, "здраво");
    log.append(e);
    (e.data as { text: string }).text = "променето";
    const records = await log.records();
    expect(records[1]?.data).toEqual({ text: "здраво" });
    expect(await verifyLog(records)).toEqual({ ok: true });
  });

  it("calls onRecord in order and surfaces its error once, without breaking the chain", async () => {
    const seen: number[] = [];
    const log = createAuditLog((r) => {
      seen.push(r.seq);
      if (r.seq === 1) throw new Error("sink is full");
    });
    log.append(start());
    log.append(say(1, "еден"));
    log.append(say(2, "два"));
    await expect(log.records()).rejects.toThrow(/sink is full/);
    expect(seen).toEqual([0, 1, 2]);
    const records = await log.records();
    expect(records).toHaveLength(3);
    expect(await verifyLog(records)).toEqual({ ok: true });
  });

  it("records survive a .jsonl round trip", async () => {
    const records = await filled(["едно", "две", "три"]);
    expect(await verifyLog(reread(records))).toEqual({ ok: true });
  });
});

describe("verifyLog", () => {
  it("rejects an empty log", async () => {
    expect(await verifyLog([])).toMatchObject({ ok: false, seq: 0 });
  });

  it("rejects a log that does not start with session.start", async () => {
    const records = await filled(["едно"]);
    expect(await verifyLog(records.slice(1))).toMatchObject({ ok: false, seq: 0 });
  });

  it("catches an edited record at its own seq", async () => {
    const records = reread(await filled(["едно", "две", "три"]));
    (records[2] as AuditRecord).data = { text: "изменето" };
    expect(await verifyLog(records)).toMatchObject({ ok: false, seq: 2, reason: expect.stringMatching(/hash/) });
  });

  it("catches a deleted record", async () => {
    const records = reread(await filled(["едно", "две", "три"]));
    records.splice(2, 1);
    expect(await verifyLog(records)).toMatchObject({ ok: false, seq: 2 });
  });

  it("catches an inserted record", async () => {
    const records = reread(await filled(["едно", "две", "три"]));
    records.splice(2, 0, { ...(records[2] as AuditRecord) });
    expect(await verifyLog(records)).toMatchObject({ ok: false, seq: 3 });
  });

  it("catches reordered records", async () => {
    const records = reread(await filled(["едно", "две", "три"]));
    const [a, b] = [records[2] as AuditRecord, records[3] as AuditRecord];
    records[2] = b;
    records[3] = a;
    expect(await verifyLog(records)).toMatchObject({ ok: false, seq: 2 });
  });

  it("catches a log cut at the front", async () => {
    const records = reread(await filled(["едно", "две", "три"]));
    records.shift();
    expect(await verifyLog(records)).toMatchObject({ ok: false, seq: 0 });
  });

  it("catches a record from another session", async () => {
    const records = reread(await filled(["едно", "две"]));
    const other = createAuditLog();
    other.append({ ...start(), session: "s_other" });
    other.append({ ...say(1, "туѓо"), session: "s_other" });
    const theirs = (await other.records())[1] as AuditRecord;
    records[2] = { ...theirs, seq: 2, prev: (records[1] as AuditRecord).hash };
    expect(await verifyLog(records)).toMatchObject({ ok: false, seq: 2 });
  });

  it("does not throw on malformed records", async () => {
    expect(await verifyLog([null as unknown as AuditRecord])).toMatchObject({ ok: false, seq: 0 });
    expect(await verifyLog([{ seq: 0 } as AuditRecord])).toMatchObject({ ok: false, seq: 0 });
  });

  it("cannot see that the end was cut off", async () => {
    const records = reread(await filled(["едно", "две", "три"]));
    expect(await verifyLog(records.slice(0, 2))).toEqual({ ok: true });
  });
});

describe("tools/verify-log.ts", () => {
  const dir = mkdtempSync(join(tmpdir(), "vezilka-audit-"));
  const run = (args: string[], env: Record<string, string> = {}) => {
    const out = spawnSync("node_modules/.bin/tsx", ["tools/verify-log.ts", ...args], {
      encoding: "utf8",
      env: { ...process.env, AUDIT_KEY: "", ...env },
    });
    return { code: out.status, text: out.stdout + out.stderr };
  };
  const writeLog = (name: string, records: AuditRecord[]): string => {
    const path = join(dir, name);
    writeFileSync(path, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
    return path;
  };
  const sealFor = (records: AuditRecord[], key: string, sealed_at = "2026-12-12T16:00:00.000Z"): string => {
    const body = {
      session: (records[0] as AuditRecord).session,
      records: records.length,
      head: (records[records.length - 1] as AuditRecord).hash,
      sealed_at,
    };
    const path = join(dir, `seal-${records.length}-${key}.json`);
    writeFileSync(path, JSON.stringify({ ...body, mac: createHmac("sha256", key).update(canonicalJson(body)).digest("hex") }));
    return path;
  };

  it("accepts a good log and reports the head", async () => {
    const records = await filled(["едно", "две"]);
    const { code, text } = run([writeLog("good.jsonl", records)]);
    expect(code).toBe(0);
    expect(text).toContain("ok: 3 records");
    expect(text).toContain(records[2]!.hash);
  });

  it("reports the first bad seq and exits 1", async () => {
    const records = await filled(["едно", "две", "три"]);
    const broken = JSON.parse(JSON.stringify(records)) as AuditRecord[];
    broken[2]!.data = { text: "изменето" };
    const { code, text } = run([writeLog("broken.jsonl", broken)]);
    expect(code).toBe(1);
    expect(text).toContain("FAIL seq 2");
  });

  it("exits 1 on a line that is not JSON", async () => {
    const path = writeLog("torn.jsonl", await filled(["едно"]));
    writeFileSync(path, readFileSync(path, "utf8") + "{not json\n");
    const { code, text } = run([path]);
    expect(code).toBe(1);
    expect(text).toContain("line 3");
  });

  it("checks a matching seal", async () => {
    const records = await filled(["едно", "две"]);
    const { code, text } = run([writeLog("sealed.jsonl", records), "--seal", sealFor(records, "k1")], { AUDIT_KEY: "k1" });
    expect(code).toBe(0);
    expect(text).toContain("seal ok");
  });

  it("rejects a seal made with another key", async () => {
    const records = await filled(["едно", "две"]);
    const { code, text } = run([writeLog("sealed2.jsonl", records), "--seal", sealFor(records, "k2")], { AUDIT_KEY: "k1" });
    expect(code).toBe(1);
    expect(text).toContain("mac");
  });

  it("needs AUDIT_KEY for --seal", async () => {
    const records = await filled(["едно"]);
    const { code, text } = run([writeLog("sealed3.jsonl", records), "--seal", sealFor(records, "k1")]);
    expect(code).toBe(1);
    expect(text).toContain("AUDIT_KEY");
  });

  it("catches a log whose end was cut off, which the chain alone cannot", async () => {
    const records = await filled(["едно", "две", "три"]);
    const seal = sealFor(records, "k1");
    const cut = records.slice(0, 2);
    expect(await verifyLog(cut)).toEqual({ ok: true });
    const { code, text } = run([writeLog("cut.jsonl", cut), "--seal", seal], { AUDIT_KEY: "k1" });
    expect(code).toBe(1);
    expect(text).toMatch(/seal covers 4 records, the log has 2/);
  });

  it("writes episodes and vla steps only for a log that verifies", async () => {
    const records = await filled(["едно"]);
    const out = join(dir, "episodes.jsonl");
    const vlaOut = join(dir, "vla.jsonl");
    const broken = JSON.parse(JSON.stringify(records)) as AuditRecord[];
    broken[1]!.hash = "0".repeat(64);
    expect(run([writeLog("bad-ep.jsonl", broken), "--episodes", out, "--vla", vlaOut]).code).toBe(1);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(vlaOut)).toBe(false);

    const log = createAuditLog();
    log.append(start());
    log.append({ seq: 1, ts: "2026-12-12T15:00:01.000Z", session: SESSION, type: "command", data: { mode: "command", text: "Вози напред.", source: "text" } });
    const ok = await log.records();
    const { code, text } = run([writeLog("ok-ep.jsonl", ok), "--episodes", out, "--vla", vlaOut]);
    expect(code).toBe(0);
    expect(text).toContain("0 vla steps");
    expect(readFileSync(vlaOut, "utf8")).toBe("");
    const lines = readFileSync(out, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ episode: `${SESSION}/1`, command: "Вози напред.", outcome: "incomplete" });
  });
});

