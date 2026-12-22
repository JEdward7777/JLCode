import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  CHUNK_HEADER_BYTES,
  CHUNK_REQUEST,
  CHUNK_RESPONSE,
  MAX_CHUNK_BYTES,
  decodeChunk,
  decodeText,
  encodeChunk,
  encodeText,
  formatToken,
  fromBase64Url,
  isDroppedRequestHeader,
  parseToken,
  randomId,
  secretHash,
  splitChunks,
  stripUnsafeText,
  toBase64Url,
  type StatusFrame,
  type TextFrame,
} from "../src/fleet/protocol";

describe("fleet codec — text frames (X-05b, settled design §2)", () => {
  it("round-trips every v1 frame type", () => {
    const status: StatusFrame = {
      t: "status",
      kind: "jlcode",
      busy: true,
      awaiting: ["approval", "input"],
      title: null,
      lastActivity: 1700000000000,
      jlcode: { sessions: 2, agents: 1, version: "0.0.0" },
    };
    const frames: TextFrame[] = [
      { t: "req", id: 7, method: "POST", path: "/chat?x=1", headers: [["content-type", "application/json"]], body: true },
      { t: "res", id: 7, status: 200, headers: [["set-cookie", "a=1"], ["set-cookie", "b=2"]] },
      { t: "end", id: 7 },
      { t: "error", id: 7, message: "boom" },
      { t: "cancel", id: 0xffffffff },
      { t: "credit", id: 7, bytes: 262144 },
      status,
    ];
    for (const f of frames) expect(decodeText(encodeText(f))).toEqual(f);
  });

  it("passes the keepalive literals through as themselves", () => {
    expect(decodeText("ping")).toBe("ping");
    expect(decodeText("pong")).toBe("pong");
  });

  it("ignores unknown frame types — forward room within v1 (§13 c)", () => {
    expect(decodeText(JSON.stringify({ t: "transcript-append", id: 1, text: "x" }))).toBeUndefined();
    expect(decodeText(JSON.stringify({ id: 1 }))).toBeUndefined();
  });

  it("drops malformed frames whole, never half a request", () => {
    expect(decodeText("{not json")).toBeUndefined();
    expect(decodeText("[1,2]")).toBeUndefined();
    expect(decodeText("null")).toBeUndefined();
    // id not a u32
    expect(decodeText(JSON.stringify({ t: "end", id: -1 }))).toBeUndefined();
    expect(decodeText(JSON.stringify({ t: "end", id: 2 ** 32 }))).toBeUndefined();
    expect(decodeText(JSON.stringify({ t: "end", id: 1.5 }))).toBeUndefined();
    // a req whose path does not start with "/" (could otherwise retarget the URL)
    expect(decodeText(JSON.stringify({ t: "req", id: 1, method: "GET", path: "evil.example/x", headers: [], body: false }))).toBeUndefined();
    // headers must be [name, value] string pairs
    expect(decodeText(JSON.stringify({ t: "req", id: 1, method: "GET", path: "/", headers: [["a"]], body: false }))).toBeUndefined();
    expect(decodeText(JSON.stringify({ t: "res", id: 1, status: 99, headers: [] }))).toBeUndefined();
    expect(decodeText(JSON.stringify({ t: "credit", id: 1, bytes: "lots" }))).toBeUndefined();
    expect(decodeText(JSON.stringify({ t: "status", kind: "jlcode", busy: "yes", awaiting: [], title: null, lastActivity: 1 }))).toBeUndefined();
  });
});

describe("fleet codec — body chunks", () => {
  it("frames type byte + u32 big-endian id + payload", () => {
    const payload = new Uint8Array([1, 2, 3]);
    const frame = encodeChunk(CHUNK_RESPONSE, 0x01020304, payload);
    expect(frame.byteLength).toBe(CHUNK_HEADER_BYTES + 3);
    expect([...frame.subarray(0, 5)]).toEqual([0x02, 0x01, 0x02, 0x03, 0x04]);
    const back = decodeChunk(frame)!;
    expect(back.type).toBe(CHUNK_RESPONSE);
    expect(back.id).toBe(0x01020304);
    expect([...back.payload]).toEqual([1, 2, 3]);
  });

  it("decodes a chunk that sits at an offset inside a larger buffer (a ws Buffer slice)", () => {
    const inner = encodeChunk(CHUNK_REQUEST, 9, new Uint8Array([5, 6]));
    const outer = new Uint8Array(inner.byteLength + 10);
    outer.set(inner, 7);
    const back = decodeChunk(outer.subarray(7, 7 + inner.byteLength))!;
    expect(back.id).toBe(9);
    expect([...back.payload]).toEqual([5, 6]);
  });

  it("takes a payload of exactly the maximum and refuses one byte more", () => {
    const max = new Uint8Array(MAX_CHUNK_BYTES).fill(7);
    const frame = encodeChunk(CHUNK_RESPONSE, 1, max);
    expect(decodeChunk(frame)!.payload.byteLength).toBe(MAX_CHUNK_BYTES);
    expect(() => encodeChunk(CHUNK_RESPONSE, 1, new Uint8Array(MAX_CHUNK_BYTES + 1))).toThrow(RangeError);
    // and a received oversized frame is ignored, not trusted
    const big = new Uint8Array(CHUNK_HEADER_BYTES + MAX_CHUNK_BYTES + 1);
    big[0] = CHUNK_RESPONSE;
    expect(decodeChunk(big)).toBeUndefined();
  });

  it("allows an empty payload, ignores short frames and unknown type bytes", () => {
    expect(decodeChunk(encodeChunk(CHUNK_REQUEST, 3, new Uint8Array()))!.payload.byteLength).toBe(0);
    expect(decodeChunk(new Uint8Array([1, 0, 0, 0]))).toBeUndefined();
    expect(decodeChunk(new Uint8Array([0x03, 0, 0, 0, 1, 9]))).toBeUndefined();
  });

  it("splits a body on 256 KiB boundaries and reassembles it byte for byte", () => {
    const body = new Uint8Array(MAX_CHUNK_BYTES * 2 + 17);
    for (let i = 0; i < body.length; i++) body[i] = i % 251;
    const parts = splitChunks(body);
    expect(parts.map((p) => p.byteLength)).toEqual([MAX_CHUNK_BYTES, MAX_CHUNK_BYTES, 17]);
    const joined = new Uint8Array(body.length);
    let at = 0;
    for (const p of parts) {
      const back = decodeChunk(encodeChunk(CHUNK_REQUEST, 1, p))!;
      joined.set(back.payload, at);
      at += back.payload.byteLength;
    }
    expect(joined).toEqual(body);
    expect(splitChunks(new Uint8Array(MAX_CHUNK_BYTES))).toHaveLength(1);
    expect(splitChunks(new Uint8Array())).toHaveLength(0);
  });
});

describe("fleet codec — headers and tokens", () => {
  it("drops the headers that must never reach a machine (§2 Headers)", () => {
    for (const h of ["Accept-Encoding", "cookie", "Authorization", "host", "cf-connecting-ip", "x-forwarded-for", "x-real-ip", "connection", "content-length", "transfer-encoding"]) {
      expect(isDroppedRequestHeader(h), h).toBe(true);
    }
    for (const h of ["content-type", "accept", "last-event-id", "if-none-match"]) expect(isDroppedRequestHeader(h), h).toBe(false);
  });

  it("formats and parses jlf1 machine tokens, refusing other shapes", () => {
    const t = { ownerKey: "gh-12345", machineId: randomId(16), secret: randomId(32) };
    expect(parseToken(formatToken(t))).toEqual(t);
    expect(parseToken("jlf2.gh-1.a.b")).toBeUndefined();
    expect(parseToken("jlf1.gh-1.a")).toBeUndefined();
    expect(parseToken("jlf1.gh-1.a.b.c")).toBeUndefined();
    expect(parseToken("jlf1.nobody.a.b")).toBeUndefined();
    expect(parseToken("jlf1.gh-1.a+b.c")).toBeUndefined();
  });

  it("hashes the secret's raw bytes — the same answer node:crypto gives", async () => {
    const secret = randomId(32);
    const expected = createHash("sha256").update(Buffer.from(secret, "base64url")).digest("base64url");
    expect(await secretHash(secret)).toBe(expected);
  });

  it("strips control characters and bidi overrides from untrusted text (§9)", () => {
    expect(stripUnsafeText("oc\u001b[31mto\u0007\u0085\u202ejosh\u2066 · é")).toBe("oc[31mtojosh · é");
    expect(stripUnsafeText("plain text")).toBe("plain text");
  });

  it("base64url round-trips without padding", () => {
    for (const n of [0, 1, 2, 3, 16, 32]) {
      const bytes = crypto.getRandomValues(new Uint8Array(n));
      const text = toBase64Url(bytes);
      expect(text).not.toMatch(/[=+/]/);
      expect(fromBase64Url(text)).toEqual(bytes);
    }
    expect(randomId(16)).toHaveLength(22);
  });

  it("stays importable by proxy/: no node: imports, no Buffer (D-122 b)", () => {
    const src = readFileSync(new URL("../src/fleet/protocol.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/from\s+["']node:/);
    expect(src).not.toMatch(/^import\s/m);
    expect(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")).not.toMatch(/\bBuffer\b/);
  });
});
