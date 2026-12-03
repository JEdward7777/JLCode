#!/usr/bin/env python3
"""Offline replay of JLCode journals: what would each prompt-cache TTL policy have cost?

Policies: all-5m, all-1h, and the adaptive rule (X-53): before each call, replay the
chain's history so far under both, and use whichever would have been cheaper.

Model of the cache (per chain = one agent's line of calls through the tree):
  - call i's cacheable prefix S = previous call's prompt (append-only transcript);
    chain resets on compaction / model-switch / prompt shrink.
  - hit iff gap since previous call's request start <= TTL of the entry; a hit refreshes.
  - cost = S*read + (P-S)*write_rate  on a hit;  P*write_rate on a miss.
  - write_rate = 1.25x base (5m) or 2x base (1h); read = catalog cached rate.
Also checks the model against reality (journals were all-5m): predicted hit vs observed cachedTokens.

Research script for X-53 / D-112 (2026-12-03) — grew one variant at a time, kept as the receipt.
Run: python3 -I harness/cache-ttl/ttl_replay.py [K]     (reads ~/.local/share/jlcode, makes no calls)
Columns / totals keys:
  5m, 1h   whole chain on one TTL                       ad (naive$)  pick the cheaper replay so far
  pa       + upgrade penalty when the 5m entry is warm  la (lapse$)  upgrade only once the 5m entry lapsed
  nw (now$) history *including* the gap before this send, with the upgrade penalty
  iv       1h for a chain's first K calls, then nw      (iv only in the TOTAL line)
  or       ORACLE: 1h exactly when the pause after this call exceeds 5m (knows the future)
  ef       ORACLE, sticky: as `or`, but never steps back down once on 1h
  rk (rt1h$) 1h for the root agent, 5m for every sub-agent; *_root/*_kid split 5m and 1h by who called
Switch rule, measured live (ttl_probe.py): a 1h lookup does NOT match a 5m entry (upgrade while warm
re-writes the whole prefix at 2x); a 5m lookup DOES match a 1h entry (downgrade is free).
Input side only — completion tokens are identical under every policy and left out.
"""
import json, glob, os, sys, collections
from datetime import datetime

CONV = os.path.expanduser('~/.local/share/jlcode/conversations')
PRICES = json.load(open(os.path.expanduser('~/.local/share/jlcode/models.json')))['prices']
CFG = {c['name']: c['model'] for c in json.load(open(os.path.expanduser('~/.config/jlcode/config.json')))['modelConfigs']}
AS_CLAUDE = os.environ.get('AS_CLAUDE')  # e.g. anthropic/claude-opus-5: replay every call as if on that model
CACHING = {'Anthropic', 'Amazon Bedrock', 'Claude Platform on AWS', 'Google', 'Google Vertex'}
T5, T60 = 300.0, 3600.0
TRACE = None
K = int(sys.argv[1]) if len(sys.argv) > 1 else 10

def ts(s): return datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()

def price(model):
    m = (model or '').split(':')[0].lstrip('~')
    p = PRICES.get(m) or PRICES.get(model or '')
    if not p: return None
    base = p['promptPerMTok'] / 1e6
    read = (p.get('cachedPromptPerMTok') or p['promptPerMTok'] * 0.1) / 1e6
    return base, read

def cost(P, S, hit, ttl, pr):
    base, read = pr
    w = base * (1.25 if ttl == T5 else 2.0)
    return S * read + (P - S) * w if hit else P * w

def load(f):
    byid, order, header = {}, [], None
    for line in open(f):
        try: e = json.loads(line)
        except Exception: continue
        if e.get('kind') == 'header': header = e
        if 'id' in e and ('type' in e): byid[e['id']] = e; order.append(e)
    return header, byid, order

def analyse(f, out):
    header, byid, order = load(f)
    if not header: return
    default_model = CFG.get(header.get('configName'))
    calls = []  # (agent, call) in file order
    for e in order:
        if e.get('type') != 'assistant': continue
        u = e.get('usage') or {}
        if not u.get('promptTokens') or (e.get('provider') not in CACHING and not AS_CLAUDE): continue
        # walk up: request start, previous call, reset markers, model
        par = byid.get(e.get('parent'))
        start = ts(par['ts']) if par and par.get('ts') else ts(e['ts'])
        prev, reset, model, cur = None, False, None, par
        while cur is not None:
            t = cur.get('type')
            if t == 'model-switch':
                model = model or cur['snapshot'].get('model')
                if prev is None: reset = True
            if t == 'compaction' and prev is None: reset = True
            if t == 'assistant' and prev is None and (cur.get('usage') or {}).get('promptTokens'):
                prev = cur
            if prev is not None and model is not None: break
            cur = byid.get(cur.get('parent'))
        model = AS_CLAUDE or model or default_model
        calls.append(dict(e=e, start=start, prev=prev, reset=reset, model=model,
                          agent=e.get('agent') or 'root'))
    if not calls: return
    nextgap = {}
    for c in calls:
        if c['prev'] is not None:
            pid = c['prev']['id']; g = c['start'] - ts(c['prev']['ts'])
            nextgap[pid] = max(nextgap.get(pid, 0), g)
    # per-chain state keyed by previous call id
    state = {}   # call id -> dict(policy -> (start, ttl))
    totals = collections.Counter(); hist = collections.defaultdict(lambda: [0.0, 0.0])
    mism = collections.Counter(); switches = 0; lastpick = {}
    gaps = []; ncalls = collections.Counter()
    for c in calls:
        e, P, pr = c['e'], c['e']['usage']['promptTokens'], price(c['model'])
        if pr is None: mism['noprice'] += 1; continue
        prev = c['prev']
        cont = prev is not None and not c['reset'] and prev['usage']['promptTokens'] <= P
        S = prev['usage']['promptTokens'] if cont else 0
        ps = state.get(prev['id']) if cont else None
        gap = c['start'] - ps['5m'][0] if ps else None
        if gap is not None: gaps.append(gap)
        # adaptive pick from this agent's history so far
        h = hist[c['agent']]
        naive = T60 if h[1] < h[0] else T5
        # penalty-aware: an upgrade while the 5m entry is still warm costs S*(2-0.1)/base units extra
        base, read = pr
        warm5 = ps is not None and ps['pa'][1] == T5 and (c['start'] - ps['pa'][0]) <= T5
        pen = S * (2*base - read) if warm5 else 0.0
        cur = ps['pa'][1] if ps else T5
        pa = T60 if (h[1] + (pen if cur == T5 else 0) < h[0]) else T5
        # lapse-only: upgrade only when the 5m cache has already lapsed (free moment); downgrade anytime
        la = T60 if (h[1] < h[0] and (cur == T60 or not warm5)) else T5
        # now-inclusive: the gap before this send is already history; price this call under both
        def _c(ttl, pttl_ok):
            hit = ps is not None and (c['start'] - ps['5m'][0]) <= ttl if ttl == T5 else ps is not None and (c['start'] - ps['1h'][0]) <= T60
            return cost(P, S, hit, ttl, pr)
        n5, n1 = h[0] + _c(T5, 1), h[1] + _c(T60, 1)
        curn = ps['nw'][1] if ps else T5
        warmn = ps is not None and curn == T5 and (c['start'] - ps['nw'][0]) <= T5
        if n1 < n5 and (curn == T60 or not warmn or n5 - n1 > S * (2*base - read)): nw = T60
        else: nw = T5
        # inverted start: 1h for the chain's first K calls, then the now-inclusive rule
        ncalls[c['agent']] += 1
        curi = ps['iv'][1] if ps else T60
        warmi = ps is not None and curi == T5 and (c['start'] - ps['iv'][0]) <= T5
        if ncalls[c['agent']] <= K: iv = T60
        elif n1 < n5 and (curi == T60 or not warmi or n5 - n1 > S * (2*base - read)): iv = T60
        else: iv = T5
        if c['agent'] in lastpick and lastpick[c['agent']] != nw: switches += 1
        lastpick[c['agent']] = nw
        rec = {}
        for name, ttl in (('5m', T5), ('1h', T60), ('ad', naive), ('pa', pa), ('la', la), ('nw', nw), ('iv', iv), ('rk', T60 if c['agent'] == 'root' else T5), ('or', T60 if nextgap.get(e['id'], 0) > 300 else T5), ('ef', T60 if (nextgap.get(e['id'], 0) > 300 or (ps is not None and ps['ef'][1] == T60)) else T5)):
            if ps:
                pstart, pttl = ps[name]
                hit = (c['start'] - pstart) <= pttl and (ttl == T5 or pttl == T60)
            else:
                hit = False
            totals[name] += cost(P, S, hit, ttl, pr)
            if name in ('5m', '1h'): totals[name + ('_root' if c['agent'] == 'root' else '_kid')] += cost(P, S, hit, ttl, pr)
            rec[name] = (c['start'], ttl)
            if name == '5m': hit5 = hit
            if name == '1h': c1 = cost(P, S, hit, ttl, pr)
            if name == '5m': c5 = cost(P, S, hit, ttl, pr)
        h[0] += c5; h[1] += c1
        if TRACE and TRACE in f: print(f"{c['agent'][:10]:10} P={P:7} S={S:7} gap={(gap or 0):7.0f} pa={int(pa)} h5={h[0]:6.2f} h1={h[1]:6.2f} c5={c5:.3f} c1={c1:.3f}")
        state[e['id']] = rec
        # reality check vs the 5m sim (journals were written all-5m)
        cached = e['usage'].get('cachedTokens') or 0
        if cont and S > 4096:
            obs_hit = cached > 0.5 * S
            if hit5 and not obs_hit: mism['pred_hit_obs_miss'] += 1
            elif not hit5 and obs_hit: mism['pred_miss_obs_hit'] += 1
            else: mism['agree'] += 1
        totals['actual'] += e['usage'].get('costUsd') or 0
        totals['calls'] += 1
        totals['kid_calls' if c['agent'] != 'root' else 'root_calls'] += 1
    out.append((os.path.basename(f), header.get('configName'), totals, mism, switches,
                sum(1 for g in gaps if 300 < g <= 3600), sum(1 for g in gaps if g > 3600)))

rows = []
for f in sorted(glob.glob(os.path.join(CONV, '*.jsonl'))):
    analyse(f, rows)
rows.sort(key=lambda r: -r[2]['5m'])
G = collections.Counter(); M = collections.Counter()
print(f"{'conv':22} {'calls':>5} {'actual$':>8} {'5m$':>8} {'1h$':>8} {'naive$':>8} {'penaw$':>8} {'lapse$':>8} {'now$':>8} {'rt1h$':>8} {'kids':>4} {'sw':>3} {'g5-60':>5} {'g>60':>4}  agree/pHit-oMiss/pMiss-oHit")
for name, cfg, t, m, sw, g560, g60 in rows:
    if not AS_CLAUDE and m['pred_hit_obs_miss'] > m['agree']: print('  (skip: caching never worked here, pre-D-58)', name); continue
    G.update(t); M.update(m)
    print(f"{name[:22]:22} {t['calls']:>5} {t['actual']:8.2f} {t['5m']:8.2f} {t['1h']:8.2f} {t['ad']:8.2f} {t['pa']:8.2f} {t['la']:8.2f} {t['nw']:8.2f} {t['rk']:8.2f} {int(t['kid_calls']):>4} {sw:>3} {g560:>5} {g60:>4}  {m['agree']}/{m['pred_hit_obs_miss']}/{m['pred_miss_obs_hit']}")
print('TOTAL', {k: round(v, 2) for k, v in G.items()}, dict(M))
