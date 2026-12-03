#!/usr/bin/env python3
"""Live probe: does OpenRouter pass cache_control.ttl='1h' through, and what does a switch cost?
Usage: ttl_probe.py <step> <nonce>   steps: write5 write1h read switch5to1h switch1hto5 late
Key is read from the JLCode config and never printed."""
import json, os, sys, urllib.request, random, string

KEY = next(c['openRouterKey'] for c in json.load(open(os.path.expanduser('~/.config/jlcode/config.json')))['modelConfigs'] if c['name'] == 'MM - Fable')
MODEL = 'anthropic/claude-haiku-5.5'

def block(tag, n_words):
    rnd = random.Random(tag)
    words = [''.join(rnd.choice(string.ascii_lowercase) for _ in range(rnd.randint(3, 8))) for _ in range(n_words)]
    return f"[{tag}] " + ' '.join(words)

def part(text, ttl):
    p = {"type": "text", "text": text}
    if ttl: p["cache_control"] = {"type": "ephemeral", **({"ttl": "1h"} if ttl == "1h" else {})}
    return p

def call(parts, label):
    body = {"model": MODEL, "max_tokens": 5, "usage": {"include": True},
            "provider": {"order": [os.environ.get("PROV", "Anthropic")], "allow_fallbacks": False},
            "messages": [{"role": "system", "content": parts},
                         {"role": "user", "content": "Reply with OK."}]}
    req = urllib.request.Request("https://openrouter.ai/api/v1/chat/completions",
                                 data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
    try:
        r = json.load(urllib.request.urlopen(req, timeout=120))
    except urllib.error.HTTPError as e:
        print(label, "HTTP", e.code, e.read().decode()[:800]); return
    print(label, r.get("provider"), json.dumps(r.get("usage")))

step, nonce = sys.argv[1], sys.argv[2]
X = block(f"X-{nonce}", 6000)   # ~ 8-9k tokens
Y = block(f"Y-{nonce}", 3000)
if step == "write5":      call([part(X, "5m")], "write5 X")
if step == "write1h":     call([part(X, "1h")], "write1h X")
if step == "read5":       call([part(X, "5m")], "read X (5m marker)")
if step == "read1h":      call([part(X, "1h")], "read X (1h marker)")
if step == "ext1h":       call([part(X, "1h"), part(Y, "1h")], "X+Y both 1h")
if step == "ext5":        call([part(X, "5m"), part(Y, "5m")], "X+Y both 5m")
if step == "ext1h5":      call([part(X, "1h"), part(Y, "5m")], "X 1h + Y 5m")
