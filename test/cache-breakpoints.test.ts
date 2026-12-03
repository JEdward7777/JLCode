/**
 * Provider-side prompt-cache breakpoints (D-26).
 *
 * The regression these guard is expensive and *silent*: JLCode declared a
 * `cache_control` field, never set it, and shipped ~24M full-price prompt tokens
 * across one 60-call conversation ($120, `cachedTokens: 0` on every single call).
 * Nothing failed — it just cost 8x more than it had to. So these assert on the
 * exact wire shape the provider needs, not merely that "a marker exists".
 */
import { describe, it, expect } from "vitest";
import {
  DEFAULT_CACHE_TTL,
  applyCacheBreakpoints,
  effectiveCacheTtl,
  supportsCacheControl,
  type WireMessage,
} from "../src/llm/cache-breakpoints";
import { OpenRouterClient } from "../src/llm/client";
import { hashRequest, requestSignature } from "../src/llm/cache";
import type { ChatMessage, ChatRequest } from "../src/llm/types";

/** Indices carrying a breakpoint, in order. */
function marked(msgs: ReturnType<typeof applyCacheBreakpoints>): number[] {
  const out: number[] = [];
  msgs.forEach((m, i) => {
    if (Array.isArray(m.content) && m.content.some((p) => p.cache_control)) out.push(i);
  });
  return out;
}

const CLAUDE = "anthropic/claude-opus-5";

describe("cache breakpoint placement (D-26)", () => {
  it("marks the stable system prefix and the last message", () => {
    const msgs: ChatMessage[] = [
      { role: "system", content: "you are a coding agent" },
      { role: "user", content: "hello" },
    ];
    expect(marked(applyCacheBreakpoints(msgs, CLAUDE))).toEqual([0, 1]);
  });

  it("puts cache_control on the content part, not the message", () => {
    // The whole original bug: a message-level field is silently ignored by the
    // provider. Only a content-block marker actually buys the discount.
    const out = applyCacheBreakpoints([{ role: "system", content: "sys" }], CLAUDE);
    expect(out[0]).toEqual({
      role: "system",
      content: [{ type: "text", text: "sys", cache_control: { type: "ephemeral", ttl: "1h" } }],
    });
    expect((out[0] as Record<string, unknown>).cache_control).toBeUndefined();
  });

  it("anchors a turn back, not one message back, when a turn ends in tool results", () => {
    // The regression that motivated the turn-aligned anchor: picking the
    // "second-to-last markable message" lands on an adjacent tool result, so the
    // anchor covers a near-identical prefix and is a wasted breakpoint.
    const msgs: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "find the TTS code" }, // 1 — the turn boundary
      { role: "assistant", content: null, tool_calls: [{ id: "a", type: "function", function: { name: "grep", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "a", name: "grep", content: "match one" }, // 3
      { role: "tool", tool_call_id: "b", name: "grep", content: "match two" }, // 4
    ];
    expect(marked(applyCacheBreakpoints(msgs, CLAUDE))).toEqual([0, 1, 4]);
  });

  it("never exceeds the provider's 4-breakpoint limit", () => {
    const msgs: ChatMessage[] = [{ role: "system", content: "sys" }];
    for (let i = 0; i < 50; i++) {
      msgs.push({ role: "user", content: `q${i}` }, { role: "assistant", content: `a${i}` });
    }
    expect(marked(applyCacheBreakpoints(msgs, CLAUDE)).length).toBeLessThanOrEqual(4);
  });

  it("skips messages with no markable content", () => {
    // A pure tool-call assistant turn has `content: null` — marking it would
    // spend a breakpoint on a block the provider has nothing to hash.
    const msgs: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "go" },
      { role: "assistant", content: null, tool_calls: [{ id: "a", type: "function", function: { name: "t", arguments: "{}" } }] },
    ];
    expect(marked(applyCacheBreakpoints(msgs, CLAUDE))).toEqual([0, 1]);
  });

  it("leaves non-Anthropic models untouched", () => {
    const msgs: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ];
    const out = applyCacheBreakpoints(msgs, "openai/gpt-5");
    expect(marked(out)).toEqual([]);
    expect(out.every((m) => typeof m.content === "string" || m.content === null)).toBe(true);
    expect(supportsCacheControl("openai/gpt-5")).toBe(false);
    expect(supportsCacheControl("anthropic/claude-opus-5")).toBe(true);
  });

  it("does not mutate the caller's transcript or its D-24 signature", () => {
    // Breakpoints are a billing directive that cannot change model output, so
    // they must not leak into the local response cache key (D-24).
    const msgs: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ];
    const before = requestSignature({ model: CLAUDE, messages: msgs });
    applyCacheBreakpoints(msgs, CLAUDE);
    expect(requestSignature({ model: CLAUDE, messages: msgs })).toBe(before);
    expect(msgs[0]!.content).toBe("sys");
  });
});

describe("OpenRouterClient sends breakpoints on the wire", () => {
  it("marks content blocks in the POST body for a Claude model", async () => {
    let body: any;
    const fakeFetch = (async (_url: any, init: any) => {
      body = JSON.parse(init.body as string);
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
            c.close();
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const client = new OpenRouterClient({ apiKey: "sk-test", fetch: fakeFetch });
    for await (const _ of client.streamChat({
      model: CLAUDE,
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ],
    })) {
      /* drain */
    }

    // The default TTL is 1 hour since X-53 (D-112).
    expect(body.messages[0].content[0].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(body.messages[1].content[0].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
  });
});

/** Post one request through the real client and return the parsed body. */
async function wireBody(req: ChatRequest): Promise<any> {
  let body: any;
  const fakeFetch = (async (_url: any, init: any) => {
    body = JSON.parse(init.body as string);
    return new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  const client = new OpenRouterClient({ apiKey: "sk-test", fetch: fakeFetch });
  for await (const _ of client.streamChat(req)) {
    /* drain */
  }
  return body;
}

/** Every marker on a wire message list, in order. */
function markers(msgs: WireMessage[]): unknown[] {
  return msgs.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((p) => p.cache_control).map((p) => p.cache_control) : []));
}

/** A turn-shaped conversation that places all three breakpoints, one of them on
 *  a multi-part attachment message's last part. */
const THREE_MARKS: ChatMessage[] = [
  { role: "system", content: "sys" },
  { role: "user", content: "look at this" },
  { role: "assistant", content: null, tool_calls: [{ id: "a", type: "function", function: { name: "read_file", arguments: "{}" } }] },
  { role: "tool", tool_call_id: "a", name: "read_file", content: "an image follows" },
  {
    role: "user",
    content: [
      { type: "text", text: "the image" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
    ],
  },
];

describe("prompt-cache TTL (X-53, D-112)", () => {
  it("absent means 1 hour, on every marker", () => {
    const out = applyCacheBreakpoints(THREE_MARKS, CLAUDE);
    expect(marked(out)).toEqual([0, 1, 4]);
    expect(markers(out)).toEqual([
      { type: "ephemeral", ttl: "1h" },
      { type: "ephemeral", ttl: "1h" },
      { type: "ephemeral", ttl: "1h" },
    ]);
    expect(DEFAULT_CACHE_TTL).toBe("1h");
  });

  it("an explicit 1h is the same wire as absent", () => {
    expect(JSON.stringify(applyCacheBreakpoints(THREE_MARKS, CLAUDE, "1h"))).toBe(
      JSON.stringify(applyCacheBreakpoints(THREE_MARKS, CLAUDE)),
    );
  });

  it("5m is byte-identical to the wire before X-53", () => {
    // Pinned from the pre-X-53 `applyCacheBreakpoints(THREE_MARKS, CLAUDE)`: the
    // bare marker, no `ttl` key at all — Anthropic's default TTL.
    const before =
      '[{"role":"system","content":[{"type":"text","text":"sys","cache_control":{"type":"ephemeral"}}]},' +
      '{"role":"user","content":[{"type":"text","text":"look at this","cache_control":{"type":"ephemeral"}}]},' +
      '{"role":"assistant","content":null,"tool_calls":[{"id":"a","type":"function","function":{"name":"read_file","arguments":"{}"}}]},' +
      '{"role":"tool","tool_call_id":"a","name":"read_file","content":"an image follows"},' +
      '{"role":"user","content":[{"type":"text","text":"the image"},' +
      '{"type":"image_url","image_url":{"url":"data:image/png;base64,AAAA"},"cache_control":{"type":"ephemeral"}}]}]';
    expect(JSON.stringify(applyCacheBreakpoints(THREE_MARKS, CLAUDE, "5m"))).toBe(before);
  });

  it("a value that is not a TTL falls back to the default rather than reaching the wire", () => {
    // A hand-edited config.json can hold anything; Anthropic 400s on an unknown ttl.
    expect(effectiveCacheTtl("2h")).toBe("1h");
    expect(effectiveCacheTtl(undefined)).toBe("1h");
    expect(effectiveCacheTtl("5m")).toBe("5m");
    expect(markers(applyCacheBreakpoints(THREE_MARKS, CLAUDE, "2h" as never))).toEqual(
      markers(applyCacheBreakpoints(THREE_MARKS, CLAUDE, "1h")),
    );
  });

  it("non-Anthropic models get no markers under either TTL", () => {
    for (const ttl of [undefined, "1h", "5m"] as const) {
      const out = applyCacheBreakpoints(THREE_MARKS, "openai/gpt-5", ttl);
      expect(out).toEqual(THREE_MARKS);
      expect(markers(out)).toEqual([]);
    }
  });

  it("the client puts the request's TTL on the markers, and never on the body's top level", async () => {
    const msgs: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ];
    const hour = await wireBody({ model: CLAUDE, messages: msgs, cacheTtl: "1h" });
    expect(markers(hour.messages)).toEqual([
      { type: "ephemeral", ttl: "1h" },
      { type: "ephemeral", ttl: "1h" },
    ]);
    expect("cacheTtl" in hour).toBe(false);

    const five = await wireBody({ model: CLAUDE, messages: msgs, cacheTtl: "5m" });
    expect(markers(five.messages)).toEqual([{ type: "ephemeral" }, { type: "ephemeral" }]);
    expect("cacheTtl" in five).toBe(false);

    // A non-Anthropic route: the TTL is a no-op — no markers, no field.
    const gpt = await wireBody({ model: "openai/gpt-5", messages: msgs, cacheTtl: "1h" });
    expect(gpt.messages).toEqual(msgs);
    expect("cacheTtl" in gpt).toBe(false);
  });

  it("stays out of the D-24 request signature", () => {
    // It cannot change what the model says, so a recorded response must stay
    // valid whichever TTL the config picks.
    const base: ChatRequest = { model: CLAUDE, messages: [{ role: "user", content: "hi" }] };
    const sig = requestSignature(base);
    expect(requestSignature({ ...base, cacheTtl: "1h" })).toBe(sig);
    expect(requestSignature({ ...base, cacheTtl: "5m" })).toBe(sig);
    expect(hashRequest({ ...base, cacheTtl: "5m" })).toBe(hashRequest(base));
  });
});
