// Long Tail Scout — alert outcome tracker
// Accountability: every alert is followed up ~24h later with an honest report
// of what happened to the token. Written to pending_outcomes.json; the bot
// broadcasts them like alerts. All numbers come from the same archived scans.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const OUT_FILE = process.env.SCOUT_OUTCOMES_FILE ?? new URL('../pending_outcomes.json', import.meta.url).pathname;
const SENT_FILE = process.env.SCOUT_OUT_SENT_FILE ?? new URL('../state/outcomes_sent.json', import.meta.url).pathname;

function loadSent() {
  try { return JSON.parse(readFileSync(SENT_FILE, 'utf8')); } catch { return { sent: [] }; }
}
function saveSent(s) { writeFileSync(SENT_FILE, JSON.stringify(s, null, 1)); }

// score history for a pool from archived snapshots
function history(pool, snaps) {
  const out = [];
  for (const s of snaps) {
    const p = (s.pools ?? []).find((x) => x.pool === pool);
    if (p) out.push({ at: s.at, score: p.score, reserve: p.reserve });
  }
  return out;
}

// Verdict emoji by 24h score change
function verdict(delta) {
  if (delta == null) return '⚪ no data';
  if (delta >= 10) return '🟢 held / strengthened';
  if (delta >= -5) return '🟡 roughly flat';
  if (delta >= -25) return '🟠 weakening';
  return '🔴 collapsed';
}

// builds outcome lines for alerts whose first alert was >= LOOKBACK_H ago and
// not yet reported. report = current scan, alertsSent = state/alerted.json-ish
// (pool -> first alert time), snaps = archived scans.
export function buildOutcomes(report, firstAlertAt, snaps = [], sentState = loadSent(), lookbackH = 24) {
  const done = new Set(sentState.sent);
  const now = Date.parse(report.generated_at);
  const lines = [];
  for (const r of report.results ?? []) {
    if (!firstAlertAt[r.pool]) continue;               // only tokens we ever alerted
    if (done.has(r.pool)) continue;                    // already reported once
    const first = Date.parse(firstAlertAt[r.pool]);
    if (now - first < lookbackH * 36e5) continue;      // wait ~24h
    const hist = history(r.pool, snaps);
    const start = hist.length ? hist[0] : { at: firstAlertAt[r.pool], score: null, reserve: null };
    const dScore = r.score != null && start.score != null ? Math.round((r.score - start.score) * 10) / 10 : null;
    const dLiq = r.reserve != null && start.reserve != null
      ? Math.round(((r.reserve - start.reserve) / Math.max(1, start.reserve)) * 100) : null;
    lines.push({
      pool: r.pool,
      name: r.name,
      network: (r.network || 'solana').toUpperCase(),
      text: [
        `📋 24h follow-up: ${r.name} | ${r.network.toUpperCase()}`,
        `Alert at ${Math.round(start.score ?? 0)}/100 → now ${Math.round(r.score ?? 0)}/100 — ${verdict(dScore)}`,
        dLiq != null ? `💧 Liquidity ${dLiq >= 0 ? '+' : ''}${dLiq}% since alert` : null,
        `🧠 This is the honest audit trail: scores follow the data, up or down.`,
      ].filter(Boolean).join('\n'),
    });
  }
  return lines;
}

export function markOutcomes(lines, sentState = loadSent()) {
  const s = new Set(sentState.sent);
  for (const l of lines) s.add(l.pool);
  saveSent({ sent: [...s] });
}
