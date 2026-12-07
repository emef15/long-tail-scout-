#!/usr/bin/env python3
# Long Tail Scout — Telegram community alert bot
# Long-polls a Telegram bot token, records subscribers (/start), and broadcasts
# pending scout alerts to all of them. No third-party framework, stdlib only.
#
# Env/files:
#   TG_BOT_TOKEN   — bot token from @BotFather (never committed)
#   SUBS_FILE      — subscriber list (default: state/telegram_subs.json)
#   ALERTS_FILE    — pending_alerts.json written by src/run_alerts.ts
#   SENT_FILE      — ids of alerts already broadcast (dedupe)
import json, os, sys, time, urllib.request, urllib.parse
from pathlib import Path

TOKEN = os.environ.get('TG_BOT_TOKEN', '')
ROOT = Path(os.environ.get('SCOUT_ROOT', '/home/agentuser/longtail/scout'))
SUBS_FILE = ROOT / 'state/telegram_subs.json'
ALERTS_FILE = ROOT / 'pending_alerts.json'
SENT_FILE = ROOT / 'state/alerts_sent.json'
STATE_DIR = ROOT / 'state'

def api(method, **params):
    data = urllib.parse.urlencode(params).encode()
    req = urllib.request.Request(f'https://api.telegram.org/bot{TOKEN}/{method}', data=data)
    with urllib.request.urlopen(req, timeout=70) as r:
        return json.loads(r.read())

def load(path, default):
    try: return json.loads(path.read_text())
    except Exception: return default

def save(path, obj):
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj))

def handle_update(u, subs):
    msg = u.get('message') or u.get('channel_post') or {}
    chat_id = str(msg.get('chat', {}).get('id', ''))
    text = (msg.get('text') or '').strip()
    low = text.lower()
    if not chat_id: return
    if low.startswith('/start') or low.startswith('/subscribe'):
        if chat_id not in subs:
            subs[chat_id] = {'joined': msg.get('date'), 'name': msg.get('chat', {}).get('title') or msg.get('from', {}).get('first_name', '')}
            save(SUBS_FILE, subs)
            api('sendMessage', chat_id=chat_id, text=(
                "🔍 Long Tail Scout\n"
                "Autonomous scanner for freshly-launched Solana tokens.\n\n"
                "✅ Subscribed — you'll get a ping whenever a token passes the security gate with score >= 80.\n\n"
                "Commands:\n"
                "/latest — current top-5 board\n"
                "/movers — biggest score changes between scans\n"
                "/score <name> — full breakdown for one token\n"
                "/how — how the score works\n"
                "/about — links & data source\n"
                "/unsubscribe — stop alerts"))
            print(f"[bot] +subscriber {chat_id}")
        else:
            api('sendMessage', chat_id=chat_id, text="Already subscribed ✅ /latest for the current board.")
    elif low.startswith('/unsubscribe'):
        subs.pop(chat_id, None)
        save(SUBS_FILE, subs)
        api('sendMessage', chat_id=chat_id, text="Unsubscribed. 🖖")
        print(f"[bot] -subscriber {chat_id}")
    elif low.startswith('/network'):
        r = load(ROOT / 'report.json', {})
        nets = sorted({(x.get('network') or 'solana') for x in (r.get('results') or [])})
        q = text.split(' ', 1)[1].strip().lower() if ' ' in text else ''
        if not q:
            counts = {}
            for x in (r.get('results') or []):
                counts[x.get('network') or 'solana'] = counts.get(x.get('network') or 'solana', 0) + 1
            lines = [f"• {k.upper()}: {v} token(s)" for k, v in sorted(counts.items(), key=lambda kv: -kv[1])]
            api('sendMessage', chat_id=chat_id, text="Networks in the latest scan:\n" + "\n".join(lines) +
                "\n\nUse /network <name> to see the top of one chain, e.g. /network base"); return
        if q not in nets:
            api('sendMessage', chat_id=chat_id, text=f"'{q}' not in the latest scan (have: {', '.join(nets)})."); return
        results = [x for x in (r.get('results') or []) if (x.get('network') or 'solana') == q][:5]
        gen = r.get('generated_at', '')[:16].replace('T', ' ')
        lines = [f"[{x.get('score','-')}] {x['name']} — gate {'PASS' if x.get('security',{}).get('pass') else 'FAIL'}\nCA: `{x.get('addr','')}`" for x in results]
        api('sendMessage', chat_id=chat_id, parse_mode='Markdown', text=f"{q.upper()} top-5 ({gen} UTC):\n" + "\n\n".join(lines))
    elif low.startswith('/latest'):
        r = load(ROOT / 'report.json', {})
        all_res = (r.get('results') or [])
        # curated: gate PASS first, then by score; flag bot-burst (dev-bot buying: many buys, few buyers)
        def burst(x):
            b = x.get('buyers6h') or 0
            return (x.get('buys6h') or 0) / b if b else 0
        results = sorted(all_res, key=lambda x: (not x.get('security', {}).get('pass'), -(x.get('score') or 0)))[:5]
        if not results:
            api('sendMessage', chat_id=chat_id, text="No scan yet."); return
        gen = r.get('generated_at', '')[:16].replace('T', ' ')
        lines = []
        for x in results:
            bp = burst(x)
            flag = ' ⚠️bot-burst' if bp >= 50 else ''
            extra = f" · ⚠️ {bp:.0f} buys/buyer" if bp >= 50 else ''
            lines.append(f"[{x.get('score','-')}] {x['name']} · {(x.get('network') or 'solana').upper()} — gate {'PASS' if x.get('security',{}).get('pass') else 'FAIL'} · smart {x.get('smartMoney',{}).get('smart_net_positive','-')}/{x.get('smartMoney',{}).get('traders_sampled','-')}{flag}\nCA: `{x.get('addr','')}`")
        api('sendMessage', chat_id=chat_id, parse_mode='Markdown', text=f"Latest scan ({gen} UTC) — curated: gate PASS first. Tap CA to copy:\n" + "\n\n".join(lines))
    elif low.startswith('/movers'):
        tm = load(ROOT / 'tm.json', {})
        mv = (tm.get('movers') or {}).get('movers') or []
        comp = (tm.get('movers') or {}).get('compared') or []
        interesting = [m for m in mv if (m.get('delta') not in (None, 0)) or m.get('note')][:6]
        if not interesting:
            api('sendMessage', chat_id=chat_id, text="No movements yet — need at least 2 archived scans."); return
        lines = []
        for m in interesting:
            d = m.get('delta')
            dtxt = 'new' if d is None else (f"{d:+.1f}" if isinstance(d,(int,float)) else str(d))
            note = f" ({m['note']})" if m.get('note') else ''
            lines.append(f"{m['name']}: {m.get('prevScore','—')} → {m.get('score','-')} ({dtxt}){note}")
        head = f"Time machine ({len(tm.get('scans_archived',[]))if isinstance(tm.get('scans_archived'),list) else tm.get('scans_archived',0)} scans archived"
        if comp: head += f" · {comp[0][11:16]} → {comp[1][11:16]} UTC"
        api('sendMessage', chat_id=chat_id, text=head + "):\n" + "\n".join(lines))
    elif low.startswith('/score') or low.startswith('/ca'):
        # /ca <name or address> — find token by name OR by contract address
        q = text.split(' ', 1)[1].strip().lower() if ' ' in text else ''
        if not q:
            api('sendMessage', chat_id=chat_id, text="Usage: /score <name> or /ca <contract address>"); return
        r = load(ROOT / 'report.json', {})
        hits = [x for x in (r.get('results') or []) if q in (x.get('name') or '').lower() or q in (x.get('addr') or '').lower()]
        if not hits:
            api('sendMessage', chat_id=chat_id, text=f"No token matching '{q}' in the latest scan. Try /latest for names."); return
        x = hits[0]
        c = (x.get('security') or {}).get('checks') or {}
        sm = x.get('smartMoney') or {}
        api('sendMessage', chat_id=chat_id, parse_mode='Markdown', text=(
            f"{x['name']} ({(x.get('network') or 'solana').upper()}) — score {x.get('score','-')}/100\n"
            f"CA: `{x.get('addr','')}`\n\n"
            f"liquidity ${round(x.get('reserve',0)):,} · 24h vol ${round(x.get('vol24h',0)):,}\n"
            f"6h buys/sells {x.get('buys6h','-')}/{x.get('sells6h','-')} · buyers {x.get('buyers6h','-')}\n\n"
            f"Security gate: {'PASS ✅' if (x.get('security') or {}).get('pass') else 'FAIL ❌'}\n"
            f"GT score {c.get('gt_score','-')} · top-10 excl LP {c.get('top10_excl_lp_pct','-')}% · dev {c.get('dev_holding_pct','-')}%\n"
            f"mint {'revoked ✅' if c.get('mint_authority_revoked') else 'LIVE ⚠️'} · freeze {'revoked ✅' if c.get('freeze_authority_revoked') else 'LIVE ⚠️'}\n\n"
            f"Smart money {sm.get('smart_net_positive','-')}/{sm.get('traders_sampled','-')} (top traders w/ lifetime PnL >$10k, net-positive)\n\n"
            f"Every number traced to Coingecko API calls — full trace in report.json."))
    elif low.startswith('/how'):
        api('sendMessage', chat_id=chat_id, text=(
            "How the score works (0–100):\n\n"
            "• liquidity 25 — USD reserve, capped at $250k\n"
            "• volume 25 — 24h USD volume, capped at $2M\n"
            "• flow 20 — 6h buys ÷ (buys+sells)\n"
            "• security gate 15 — GT score ≥60, top-10 holders excl LP ≤60%, dev ≤10%, mint & freeze revoked\n"
            "• smart money 15 — share of top-5 traders with lifetime PnL >$10k, net-positive here\n\n"
            "All inputs come from Coingecko API calls (megafilter, token info, top holders, top traders, wallet PnL). No invented metrics."))
    elif low.startswith('/about'):
        api('sendMessage', chat_id=chat_id, text=(
            "Long Tail Scout — Solana-first multi-chain token scanner, built for the @superteam × @Coingecko Long Tail hackathon (AI Agents track).\n\n"
            "Live dashboard: https://emef15.github.io/long-tail-scout-/\n"
            "Source code: https://github.com/emef15/long-tail-scout-\n\n"
            "Data: Coingecko API (onchain). Every number in every alert is traceable to a recorded API call."))
    elif low.startswith('/help'):
        api('sendMessage', chat_id=chat_id, text=(
            "Commands:\n/latest — top-5 board\n/movers — score changes between scans\n/score <name> — token breakdown\n/how — how the score works\n/about — links\n/unsubscribe — stop alerts"))

def broadcast(subs):
    alerts = load(ALERTS_FILE, {})
    sent = load(SENT_FILE, [])
    gen = alerts.get('generated_at', '')
    if not gen or gen in sent: return 0
    body = "\n\n".join(alerts.get('alerts', []))
    if not body: return 0
    text = f"🚨 Long Tail Scout — new high-signal tokens ({gen[:16]} UTC)\n\n{body}"
    n = 0
    for chat_id in list(subs):
        try:
            api('sendMessage', chat_id=chat_id, parse_mode='Markdown', text=text)
            n += 1
        except Exception as e:
            print(f"[bot] send fail {chat_id}: {e}")
    sent.append(gen)
    save(SENT_FILE, sent[-100:])
    print(f"[bot] broadcast {n} subscriber(s): {gen}")
    return n

def broadcast_outcomes(subs):
    outcomes = load(ROOT / 'pending_outcomes.json', {})
    ogen = outcomes.get('generated_at', '')
    osent = load(ROOT / 'state/outcomes_sent.json', [])
    obody = "\n\n".join(outcomes.get('lines', []))
    if not (ogen and obody) or ogen in osent: return 0
    otext = f"📋 Long Tail Scout — 24h alert follow-up ({ogen[:16]} UTC)\n\n{obody}"
    for chat_id in list(subs):
        try:
            api('sendMessage', chat_id=chat_id, text=otext)
        except Exception as e:
            print(f"[bot] outcome send fail {chat_id}: {e}")
    osent.append(ogen)
    save(ROOT / 'state/outcomes_sent.json', osent[-100:])
    print(f"[bot] outcome broadcast: {ogen}")
    return 1

def main():
    if not TOKEN:
        sys.exit('TG_BOT_TOKEN not set')
    subs = load(SUBS_FILE, {})
    offset = 0
    print('[bot] long-polling started')
    while True:
        try:
            # drain updates
            updates = api('getUpdates', offset=offset, timeout=50).get('result', [])
            for u in updates:
                offset = u['update_id'] + 1
                handle_update(u, subs)
            # broadcast pending alerts + 24h outcomes (checks every cycle ~50s)
            if alerts_pending():
                broadcast(subs)
            if outcomes_pending():
                broadcast_outcomes(subs)
        except KeyboardInterrupt:
            break
        except Exception as e:
            print(f'[bot] loop error: {e}')
            time.sleep(10)

def alerts_pending():
    try:
        alerts = load(ALERTS_FILE, {})
        sent = load(SENT_FILE, [])
        return bool(alerts.get('alerts')) and alerts.get('generated_at') not in sent
    except Exception:
        return False

def outcomes_pending():
    try:
        o = load(ROOT / 'pending_outcomes.json', {})
        osent = load(ROOT / 'state/outcomes_sent.json', [])
        return bool(o.get('lines')) and o.get('generated_at') not in osent
    except Exception:
        return False

if __name__ == '__main__':
    main()
