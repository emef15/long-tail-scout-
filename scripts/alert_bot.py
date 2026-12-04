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
    text = (msg.get('text') or '').strip().lower()
    if not chat_id: return
    if text.startswith('/start') or text.startswith('/subscribe'):
        if chat_id not in subs:
            subs[chat_id] = {'joined': msg.get('date'), 'name': msg.get('chat', {}).get('title') or msg.get('from', {}).get('first_name', '')}
            save(SUBS_FILE, subs)
            api('sendMessage', chat_id=chat_id, text=(
                "✅ Subscribed to Long Tail Scout alerts.\n"
                "You'll get a ping whenever a fresh Solana token passes the security gate with score >= 80.\n"
                "Live board: https://emef15.github.io/long-tail-scout-/\n"
                "Data: Coingecko API · /unsubscribe to stop"))
            print(f"[bot] +subscriber {chat_id}")
    elif text.startswith('/unsubscribe'):
        subs.pop(chat_id, None)
        save(SUBS_FILE, subs)
        api('sendMessage', chat_id=chat_id, text="Unsubscribed. 🖖")
        print(f"[bot] -subscriber {chat_id}")
    elif text.startswith('/latest'):
        r = load(ROOT / 'report.json', {})
        results = (r.get('results') or [])[:5]
        lines = [f"[{x.get('score','-')}] {x['name']} — gate {'PASS' if x.get('security',{}).get('pass') else 'FAIL'}" for x in results]
        api('sendMessage', chat_id=chat_id, text="Latest scan:\n" + "\n".join(lines))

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
            api('sendMessage', chat_id=chat_id, text=text)
            n += 1
        except Exception as e:
            print(f"[bot] send fail {chat_id}: {e}")
    sent.append(gen)
    save(SENT_FILE, sent[-100:])
    print(f"[bot] broadcast {n} subscriber(s): {gen}")
    return n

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
            # broadcast pending alerts (checks every cycle ~50s)
            if alerts_pending():
                broadcast(subs)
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

if __name__ == '__main__':
    main()
