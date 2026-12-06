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

const STATE_FILE = process.env.SCOUT_STATE_FILE ?? '/home/agentuser/longtail/scout/state/alerted.json';

export function loadSeen(file = STATE_FILE) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return { alerted: [], at: null }; }
}

export function saveSeen(seen, file = STATE_FILE) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...seen, at: new Date().toISOString() }, null, 1));
}

// returns array of {name, score, ...} worth alerting; does NOT mutate state
export function pickAlerts(report, seen = loadSeen()) {
  const seenSet = new Set(seen.alerted);
  return (report.results ?? []).filter((r) =>
    r.security?.pass && (r.score ?? 0) >= ALERT_SCORE && !seenSet.has(r.pool));
}

// records pools as seen; call AFTER notifications are actually delivered
export function markAlerted(alerts, seen = loadSeen(), file = STATE_FILE) {
  const seenSet = new Set(seen.alerted);
  for (const a of alerts) seenSet.add(a.pool);
  saveSeen({ alerted: [...seenSet] }, file);
}

export function formatAlert(a) {
  const c = a.security.checks;
  const net = (a.network || 'solana').toUpperCase();
  return [
    `🚨 ${a.name} (${net}) — score ${a.score}/100`,
    `CA: ${a.addr}`,
    `💧 Liquidity $${Math.round(a.reserve).toLocaleString('en-US')} · Vol24h $${Math.round(a.vol24h).toLocaleString('en-US')}`,
    `✅ Gate: GT ${Math.round(c.gt_score)} · top10 ${c.top10_excl_lp_pct}% · dev ${c.dev_holding_pct}% · mint/freeze revoked`,
    `🧠 Smart money ${a.smartMoney.smart_net_positive}/${a.smartMoney.traders_sampled} · 6h ${a.buys6h} buys / ${a.sells6h} sells`,
    `🔬 Trace: megafilter → info → top_holders → top_traders → wallet PnL`,
  ].join('\n');
}
