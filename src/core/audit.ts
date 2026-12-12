import type { AuditRecord, Event } from "./types.ts";

export const ZERO_HASH = "0".repeat(64);

function encode(v: unknown, seen: Set<object>): string {
  if (v === null) return "null";
  const t = typeof v;
  if (t === "number") {
    if (!Number.isFinite(v)) throw new Error(`canonicalJson: ${String(v)} cannot be hashed`);
    return JSON.stringify(v);
  }
  if (t === "boolean" || t === "string") return JSON.stringify(v);
  if (t !== "object") throw new Error(`canonicalJson: a ${t} cannot be hashed`);
  const o = v as Record<string, unknown>;
  if (typeof o["toJSON"] === "function") return encode((o["toJSON"] as () => unknown).call(o), seen);
  if (seen.has(o)) throw new Error("canonicalJson: the value has a cycle");
  seen.add(o);
  let out: string;
  if (Array.isArray(o)) {
    // A dropped element would change the hash on read-back, so holes become null, as JSON.stringify writes them.
    out = "[" + Array.from(o, (x: unknown) => encode(x === undefined ? null : x, seen)).join(",") + "]";
  } else {
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    out = "{" + keys.map((k) => JSON.stringify(k) + ":" + encode(o[k], seen)).join(",") + "}";
  }
  seen.delete(o);
  return out;
}

/** Object keys sorted at every level, no whitespace, undefined properties dropped. Throws rather than writing something a verifier cannot reproduce. */
export function canonicalJson(v: unknown): string {
  return encode(v, new Set());
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  // new Uint8Array() re-seats the bytes on a plain ArrayBuffer, which is what BufferSource wants.
  const bytes = new Uint8Array(typeof data === "string" ? new TextEncoder().encode(data) : data);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function hashOf(r: Omit<AuditRecord, "hash">): Promise<string> {
  return sha256Hex(canonicalJson({ seq: r.seq, ts: r.ts, session: r.session, type: r.type, data: r.data, prev: r.prev }));
}

export function createAuditLog(onRecord?: (r: AuditRecord) => void): {
  append(e: Event): void;
  records(): Promise<AuditRecord[]>;
  head(): Promise<{ records: number; head: string }>;
} {
  const records: AuditRecord[] = [];
  let prev = ZERO_HASH;
  let expected = 0;
  let failure: unknown = null;
  // crypto.subtle is async and append() is not: one chain keeps prev/hash in append order.
  let chain: Promise<void> = Promise.resolve();

  const settle = async (): Promise<void> => {
    await chain;
    if (failure !== null) {
      const f = failure;
      failure = null;
      throw f;
    }
  };

  return {
    append(e: Event): void {
      if (e.type === "telemetry") throw new Error("audit: telemetry is not logged");
      if (e.seq !== expected) throw new Error(`audit: event seq ${e.seq}, expected ${expected}`);
      // Canonicalise before the seq is spent: a rejected append must leave no hole in the chain.
      const data: unknown = JSON.parse(canonicalJson(e.data));
      expected++;
      const partial = { seq: e.seq, ts: e.ts, session: e.session, type: e.type, data };
      chain = chain.then(async () => {
        const record: AuditRecord = { ...partial, prev, hash: await hashOf({ ...partial, prev }) };
        records.push(record);
        prev = record.hash;
        try {
          onRecord?.(record);
        } catch (err) {
          // The chain must not reject: it would strand every later append.
          if (failure === null) failure = err;
        }
      });
    },
    async records(): Promise<AuditRecord[]> {
      await settle();
      return records.slice();
    },
    async head(): Promise<{ records: number; head: string }> {
      await settle();
      return { records: records.length, head: prev };
    },
  };
}

export async function verifyLog(records: AuditRecord[]): Promise<{ ok: true } | { ok: false; seq: number; reason: string }> {
  if (records.length === 0) return { ok: false, seq: 0, reason: "the log is empty" };
  let prev = ZERO_HASH;
  let session = "";
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const bad = (reason: string) => ({ ok: false as const, seq: i, reason });
    if (r === null || typeof r !== "object") return bad("not a record");
    if (r.seq !== i) return bad(`seq is ${JSON.stringify(r.seq)}, expected ${i}`);
    if (typeof r.session !== "string" || r.session === "") return bad("no session id");
    if (typeof r.hash !== "string") return bad("no hash");
    if (i === 0) {
      if (r.type !== "session.start") return bad(`record 0 is ${JSON.stringify(r.type)}, not session.start`);
      session = r.session;
    } else if (r.session !== session) return bad("the session id changed");
    if (r.prev !== prev) return bad("prev is not the previous record's hash");
    let hash: string;
    try {
      hash = await hashOf(r);
    } catch (err) {
      return bad(`cannot be hashed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (hash !== r.hash) return bad("the hash does not match the record");
    prev = r.hash;
  }
  return { ok: true };
}
