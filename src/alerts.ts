// Long Tail Scout — alert engine
// Compares a fresh scan against the last seen state; returns tokens that are
// new/high-signal and would deserve a push notification. Pure function over
// the scan report so it is testable without sending anything.
//
// A token is alerted when:
//   - it passed the security gate, AND
//   - score >= ALERT_SCORE, AND
//   - it was never alerted before (state file keeps pool ids already sent)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const ALERT_SCORE = 80;

const STATE_FILE = process.env.SCOUT_STATE_FILE ?? new URL('../state/alerted.json', import.meta.url).pathname;

export function loadSeen(file = STATE_FILE) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return { alerted: [], at: null }; }
}

export function saveSeen(seen, file = STATE_FILE) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...seen, at: new Date().toISOString() }, null, 1));
}

// returns array of {name, score, ...} worth alerting; does NOT mutate state
// A token alerts when gate passes AND score >= ALERT_SCORE AND either:
//   - never alerted before, OR
//   - new-high: score improved by >= ALERT_UPGRADE points vs the last alerted score
export const ALERT_UPGRADE = 10;

export function pickAlerts(report, seen = loadSeen()) {
  const seenSet = new Set(seen.alerted);
  const scores = seen.scores ?? {}; // pool -> last alerted score
  return (report.results ?? []).filter((r: any) => {
    if (!r.security?.pass || (r.score ?? 0) < ALERT_SCORE) return false;
    if (!seenSet.has(r.pool)) return true;
    const prev = scores[r.pool];
    return typeof prev === 'number' && (r.score ?? 0) - prev >= ALERT_UPGRADE;
  }).map((r: any) => {
    const prev = scores[r.pool];
    if (seenSet.has(r.pool)) r.upgrade_from = prev; // mark re-alert so formatter can say "new high"
    return r;
  });
}

// records pools as seen; call AFTER notifications are actually delivered
export function markAlerted(alerts, seen = loadSeen(), file = STATE_FILE) {
  const seenSet = new Set(seen.alerted);
  const scores = { ...(seen.scores ?? {}) };
  for (const a of alerts) { seenSet.add(a.pool); scores[a.pool] = a.score; }
  saveSeen({ alerted: [...seenSet], scores }, file);
}

export function formatAlert(a) {
  const c = a.security.checks;
  const net = (a.network || 'solana').toUpperCase();
  // score bar: 10 dots, filled = score/10 (SOLTRENDING style)
  const filled = Math.max(0, Math.min(10, Math.round((a.score ?? 0) / 10)));
  const bar = '🟢'.repeat(filled) + (filled < 10 ? '⚪'.repeat(10 - filled) : '');
  const dex = net === 'SOLANA' ? 'solana' : (net === 'BASE' ? 'base' : 'bsc');
  // token age with color: 🟢 <24h · 🟡 24-48h · 🟠 48-72h
  const ageH = a.created ? (Date.now() - Date.parse(a.created)) / 36e5 : null;
  const ageDot = ageH === null ? '⚪' : (ageH < 24 ? '🟢' : ageH < 48 ? '🟡' : '🟠');
  const ageTxt = ageH === null ? 'n/a' : (ageH < 1 ? `${Math.round(ageH * 60)} min` : `${Math.round(ageH)} h`);
  // holders with color: 🟢 >1000 · 🟡 300-1000 · 🟠 <300
  const hc = c.holder_count ?? 0;
  const hDot = hc > 1000 ? '🟢' : hc >= 300 ? '🟡' : '🟠';
  return [
    `🚨 ${a.upgrade_from != null ? `📈 NEW HIGH ${a.name} | ${net} — ${a.score}/100 (was ${a.upgrade_from})` : `${a.name} | ${net} — ${a.score}/100`}`,
    bar,
    ``,
    `${ageDot} Age: ${ageTxt} · ${hDot} Holders: ${hc.toLocaleString('en-US')}`,
    `💰 Liquidity: $${Math.round(a.reserve).toLocaleString('en-US')}`,
    `📈 Vol 24h: $${Math.round(a.vol24h).toLocaleString('en-US')}`,
    `🛒 6h: ${a.buys6h} buys / ${a.sells6h} sells${(a.buys6h ?? 0) / Math.max(1, a.buyers6h ?? 1) >= 50 ? ` ⚠️ bot-burst (${Math.round((a.buys6h ?? 0) / Math.max(1, a.buyers6h ?? 1))} buys/buyer — likely dev-wallet activity)` : ''}`,
    `🧠 Smart money: ${a.smartMoney.smart_net_positive}/${a.smartMoney.traders_sampled} verified traders`,
    `🛡️ Gate PASS: GT ${Math.round(c.gt_score)} · top10 ${c.top10_excl_lp_pct}% · dev ${c.dev_holding_pct}% · mint/freeze revoked`,
    ``,
    `📍 CA: \`${a.addr}\``,
    `🔎 [DexScreener](https://dexscreener.com/${dex}/${a.addr}) | 🌐 [Live Board](https://emef15.github.io/long-tail-scout-/)`,
    `📊 Data: Coingecko API — every number traceable (full trace in report.json)`,
  ].join('\n');
}
