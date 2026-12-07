# Long Tail Scout — Solana-first multi-chain token scanner

An autonomous fresh-token scanner for the **Long Tail** hackathon (Coingecko API × Superteam), AI Agents track. Solana is the primary network, with Base and BSC covered by the same pipeline.

Long Tail Scout finds freshly-launched tokens that are actually worth looking at, and explains **why** — every number in its output is traceable to a specific Coingecko API call. No invented metrics, no black-box scores.

## What it does

Five stages, each one a documented Coingecko endpoint:

| Stage | Endpoint | What it answers |
|---|---|---|
| 1. Discovery | `/onchain/pools/megafilter` | Which Solana pools are fresh (≥24h), liquid (≥$50k reserve), traded (≥$100k/24h, ≥500 tx) **and** carry a good GT score? |
| 2. Security gate | `/onchain/networks/solana/tokens/{addr}/info` | GT score, holder distribution, developer holding %, mint & freeze authority — is the token safe to touch? |
| 3. Holder concentration | `/onchain/networks/solana/tokens/{addr}/top_holders` | Top-10 ownership **excluding the LP**, so liquidity isn't mistaken for whale concentration |
| 4. Smart money | `/onchain/networks/solana/tokens/{addr}/top_traders` + `/onchain/wallets/{addr}/pnl` | Are the token's most profitable traders actually good traders (lifetime realised PnL > $10k), and are they net-positive here? |
| 5. Momentum | megafilter `transactions.h6` | 6h buys vs sells vs unique buyers — is the flow real or churn? |

Output: a 0–100 launch-readiness score, plus the full API trace (path, params, status, timestamp) for every call made.

## Built for this hackathon (from 1 Dec onwards)

Long Tail Scout was built entirely during the Long Tail hackathon window (1–15 Dec). Nothing predates it:

- **1–2 Dec** — scanner core (`src/scanner.ts`, `src/run.ts`): megafilter discovery, security gate, holder concentration, wallet-PnL smart money, traced scoring.
- **3 Dec** — static dashboard (`dashboard/`) with per-chain filters and Coingecko attribution, deployed to GitHub Pages.
- **4–5 Dec** — community alert engine (`src/run_alerts.ts`, `src/alerts.ts`) + live Telegram bot (`scripts/alert_bot.py`) with a watchdog; hackathon submission shipped.
- **5–7 Dec** — time machine (`src/timemachine.ts`): 4-hourly snapshot archive, dashboard movers strip, `/movers` command; token-outcome follow-ups (`src/outcomes.ts`) so every alert gets an honest 24h report.
- **7–8 Dec** — subscriber menu (`setMyCommands`), dedupe so 24h follow-ups are delivered exactly once.

## Score

```
score = liquidity (25) + 24h volume (25) + buy/sell flow (20) + security gate (15) + smart money (15)
```

- **liquidity**: reserve in USD, capped at $250k
- **volume**: 24h USD volume, capped at $2M
- **flow**: buys ÷ (buys + sells) over 6h
- **gate**: 15 points only if every security check passes (GT ≥ 60, top-10 excl-LP ≤ 60%, dev holding ≤ 10%, mint authority revoked, freeze authority revoked)
- **smart money**: a trader counts as smart only if **(1)** lifetime *realised* PnL > $10k (unrealized/paper gains excluded, the API separates the two), **(2)** net-positive on this specific token, sampled from the pool's recent top traders (`sort=realized_pnl_usd_desc`). Old entries age out of the sample. Smart money can nudge a score but never carries one: it is 15 of 100 points behind the security gate.

## How Coingecko API is used

Everything. There is no other data source:

- **Discovery** — `/onchain/pools/megafilter` with server-side floors (`reserve_in_usd_min`, `h24_volume_usd_min`, `pool_created_hour_min`, `tx_count_min`, `checks=good_gt_score`) so the scanner never pages through junk.
- **Security** — `/onchain/networks/solana/tokens/{address}/info` provides `gt_score` with its `gt_score_details` breakdown, `holders.distribution_percentage`, `developer_holding_percentage`, `mint_authority` and `freeze_authority`. All surfaced verbatim in the output.
- **Concentration** — `/onchain/networks/solana/tokens/{address}/top_holders` returns labelled holders, so the LP row is excluded before the top-10 share is computed.
- **Smart money** — `/onchain/networks/solana/tokens/{address}/top_traders?sort=realized_pnl_usd_desc` for who won on this token, then `/onchain/wallets/{address}/pnl?networks=solana` to check whether that wallet's lifetime record backs the label.
- **Attribution** — the dashboard footer and every report attribute data to Coingecko; `report.json` carries the per-call trace, so a reviewer can re-run any single number.

The key is read from the `CG_API_KEY` environment variable (see `.env.example`) and never committed.

## How Solana & other chains are used

- **Solana is the primary network**: the security gate uses Solana-specific SPL safety signals (mint & freeze authority state, developer holding %, LP-holder labels) that EVM chains don't expose.
- Multi-chain is built in: the scanner runs `solana,base,bsc` through the same megafilter (env `SCOUT_NETWORKS` to change), and every token carries its network id — dashboard has per-chain badges + filters, the bot has `/network <chain>`.
- On EVM chains the gate adapts honestly: GT score + holder concentration (authority fields don't exist there), and each card notes this so no check is silently skipped.
- Wallet PnL and top traders are queried per network, so smart money on Base is measured against Base wallets.

## Setup

```bash
# Node 22+ — no dependencies, uses the built-in fetch
cp .env.example .env      # then put your Coingecko Demo/Pro key in .env
export CG_API_KEY=...     # or: set -a; . ./.env; set +a

node src/run.ts           # one scan -> report.json + stdout table
```

Open the dashboard:

```bash
cp report.json dashboard/report.json
python3 -m http.server 8799 --directory dashboard
# http://localhost:8799
```

The dashboard is static HTML/CSS/JS: it fetches `report.json` next to it and renders the board. No build step, no network calls of its own.

## Demo

🎬 **Demo video (~1 min): [watch on X](https://x.com/EMEF0815/status/2128731358457663635)** — full walkthrough: live scan → security gate → alerts → Telegram bot → dashboard time machine. A copy is also in `demo/demo.mp4`.

## Community alerts (Telegram)

**Try it live: [@Scanerscout_bot](https://t.me/Scanerscout_bot)** — send `/start` to subscribe, `/latest` for the current board (with CA, tap-to-copy), `/network base` for a per-chain view, `/ca <address>` for a token breakdown.

The bot (`scripts/alert_bot.py`, stdlib only) long-polls Telegram, keeps a subscriber list, and broadcasts `pending_alerts.json` written by the scan runner. It answers `/latest`, `/network`, `/movers`, `/ca`, `/how`, `/about`. A watchdog script (`scripts/bot_guard.sh`) restarts it if it dies. To run your own: create a bot with @BotFather and set `TG_BOT_TOKEN` (env) — never committed.

## Time machine

Every scan is archived (last 6 weeks of 4-hourly snapshots in `state/snapshots/`). The dashboard shows a **time machine strip**: score movers between the last two scans (e.g. `Pois +0.2`, `CARDS new (new in latest scan)`), and flags meaningful transitions like a security gate flipping to PASS or smart-money counts changing. Because the agent scans on a schedule, each token accumulates a verifiable history — all from the same traced Coingecko API calls.

## Alerts

After every scan the engine evaluates the board: any token that passed the security gate with a score >= 80 and was never alerted before becomes an alert. Alerts are recorded with their full Coingecko trace in `pending_alerts.json`, and the pool ids are remembered in `state/alerted.json` so nothing is sent twice.

Run a scan + alert check:

```bash
node src/run_alerts.ts
```

The Telegram delivery of these alerts runs outside the repo (environment-specific), keeping the scanner itself free of any credentials.

## Files

```
src/scanner.ts    discovery -> security -> holders -> smart money -> score, with a traced api() wrapper
src/run.ts        one scan, writes report.json, prints the board
dashboard/        index.html (static board) + report.json (the scan it renders)
```

## Sample output

```
[90.1] STONK / SOL   | liq $571,787  | vol $10,892,774 | buys/sells 6h 5845/5740 | gate PASS (gt 85, top10 0%) | smart 5/5
[90.1] TRUMP / USDC  | liq $3,686,307 | vol $4,655,006 | buys/sells 6h 2800/2724 | gate PASS (gt 87, top10 0%) | smart 5/5
[89.6] CLAUDIA / SOL | liq $486,315  | vol $2,643,342 | buys/sells 6h 1715/1863 | gate PASS (gt 89, top10 0%) | smart 5/5
```

## Known gaps & roadmap

Stated openly rather than papered over:

- **EVM gate is shallower by design**: Base/BSC don't expose mint/freeze authority, so the gate there is GT score + holder concentration. Honeypot simulation and sell-tax detection are not in yet — top of the roadmap for the EVM pipeline.
- **Entry timing is not measured**: smart money looks at realised outcomes, not whether a wallet entered before public liquidity (or received tokens by transfer). Recent-trader sampling blunts this, it doesn't eliminate it.
- **Crowd-wide profitability is approximated**: the trader sample (top 5) stands in for the whole holder base — per-holder PnL isn't exposed by the API.

## Notes & limits

- Discovery is bounded to the top 8 pools per scan to keep the run inside a modest API budget; the pipeline is sequential and deterministic.
- A wallet PnL call that fails never kills a scan — the trader is simply not counted as smart money.
- Scores are a triage aid, not investment advice. The security gate encodes objective on-chain facts; the weighting is a product choice, stated openly above.

## License

MIT

Data: [Coingecko API](https://www.coingecko.com/en/api) — onchain data for Solana.
