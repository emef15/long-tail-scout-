#!/bin/bash
# keeps the telegram bot alive; runs from cron every 10 minutes
if ! pgrep -f alert_bot.py > /dev/null; then
  cd /home/agentuser/longtail/scout
  export TG_BOT_TOKEN=$(cat /home/agentuser/longtail/.tg_bot_token)
  setsid nohup python3 scripts/alert_bot.py >> /tmp/scout_bot.log 2>&1 &
  echo "$(date -u +%FT%TZ) bot restarted by guard" >> /tmp/scout_bot.log
fi
