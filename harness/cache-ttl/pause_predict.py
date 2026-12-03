#!/usr/bin/env python3
"""X-53 / D-112 follow-up: can the pause after a model call be predicted?

For every call i with a following call j on the same chain, the pause is j's request start minus i's end.
Groups the pauses two ways:
  ENDING  — how call i's reply ended (a tool name, or 'final' = no tool call). Known only AFTER i is sent,
            but i's cache entry (and its TTL) is written when i is SENT — so this is the unusable ideal.
  BEFORE  — what call i was sent in response to (user / tool name / inbox), plus whether a background
            process or open sub-agent existed. Known at send time — usable.
Run: python3 -I harness/cache-ttl/pause_predict.py      (reads ~/.local/share/jlcode, makes no calls)
"""
import json, glob, os, collections
from datetime import datetime

CONV = os.path.expanduser('~/.local/share/jlcode/conversations')
ts = lambda s: datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()

def bucket(g):
    return '<5m' if g <= 300 else '5-60m' if g <= 3600 else '>1h'

ending = collections.defaultdict(collections.Counter)
before = collections.defaultdict(collections.Counter)
for f in glob.glob(os.path.join(CONV, '*.jsonl')):
    byid, kids = {}, collections.defaultdict(list)
    for line in open(f):
        try: e = json.loads(line)
        except Exception: continue
        if 'id' in e and 'type' in e:
            byid[e['id']] = e
    calls = [e for e in byid.values() if e.get('type') == 'assistant' and e.get('usage')]
    # previous call on the chain for each call
    nxt = collections.defaultdict(list)
    for e in calls:
        cur = byid.get(e.get('parent'))
        while cur is not None:
            if cur.get('type') in ('compaction', 'model-switch'): cur = None; break
            if cur.get('type') == 'assistant' and cur.get('usage'): break
            cur = byid.get(cur.get('parent'))
        if cur is not None: nxt[cur['id']].append(e)
    for i in calls:
        tcs = i.get('toolCalls') or []
        names = sorted({tc['function']['name'] for tc in tcs})
        end = 'final' if not names else ('run_command(bg)' if names == ['run_command'] and any('"background": true' in (tc['function'].get('arguments') or '').replace('":true', '": true') for tc in tcs) else '+'.join(names))
        par = byid.get(i.get('parent'))
        if not par: continue
        b = par.get('type')
        if b == 'tool': b = 'after ' + par.get('name', '?')
        elif b == 'user': b = 'after user'
        else: b = 'after ' + str(b)
        for j in nxt[i['id']]:
            jp = byid.get(j.get('parent'))
            if not jp or not jp.get('ts'): continue
            g = ts(jp['ts']) - ts(i['ts'])
            k = bucket(g)
            ending[end][k] += 1
            before[b][k] += 1

def show(title, d, top=18):
    print(f"\n== {title}")
    print(f"{'class':38} {'n':>6} {'<5m':>7} {'5-60m':>7} {'>1h':>6}")
    for k, c in sorted(d.items(), key=lambda kv: -sum(kv[1].values()))[:top]:
        n = sum(c.values())
        print(f"{k[:38]:38} {n:6} {100*c['<5m']/n:6.1f}% {100*c['5-60m']/n:6.1f}% {100*c['>1h']/n:5.1f}%")

show('ENDING of the reply (ideal, not usable at send time)', ending)
show('BEFORE: what the call was sent after (usable)', before)
