// Long Tail Scout — one scan + alert evaluation + time machine archive.
// Writes report.json (live board) and tm.json (time machine payload for the
// dashboard). New high-signal tokens go to pending_alerts.json for delivery.
import { scanOnce } from './scanner.ts';
import { pickAlerts, markAlerted, formatAlert, loadSeen, saveSeen } from './alerts.ts';
import { archiveScan, timeMachine } from './timemachine.ts';
import { buildOutcomes, markOutcomes } from './outcomes.ts';
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';

// pool -> first-alert time, for the 24h outcome follow-up
function firstAlertAt() {
  const f = 'state/alerted.json';
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'));
    return j.first_alert_at ?? {};
  } catch { return {}; }
}
function stampFirstAlert(pools, ts) {
  const f = 'state/alerted.json';
  let j = {}; try { j = JSON.parse(readFileSync(f, 'utf8')); } catch {}
  j.first_alert_at ??= {};
  for (const p of pools) if (!j.first_alert_at[p]) j.first_alert_at[p] = ts;
  writeFileSync(f, JSON.stringify(j, null, 1));
}

const report = await scanOnce();
mkdirSync('state', { recursive: true });
writeFileSync('report.json', JSON.stringify(report, null, 1));

// archive + build time machine BEFORE marking alerts, so history is complete
archiveScan(report);
const tm = timeMachine(report);
writeFileSync('tm.json', JSON.stringify(tm, null, 1));

const seen = loadSeen();
const alerts = pickAlerts(report, seen);

console.log(`[scout] ${report.results.length} tokens scanned, ${alerts.length} new alert(s), ${tm.scans_archived} scans archived`);
for (const r of report.results) {
  const gate = r.security?.pass ? 'PASS' : 'FAIL';
  console.log(`[${r.score ?? '-'}] ${r.name} | gate ${gate} | liq $${Math.round(r.reserve).toLocaleString('en-US')} | smart ${r.smartMoney?.smart_net_positive ?? '-'}/${r.smartMoney?.traders_sampled ?? 0}`);
}
for (const m of tm.movers.movers ?? []) {
  if (m.delta !== null && m.delta !== 0 || m.note)
    console.log(`  tm: ${m.name} ${m.prevScore ?? 'new'} -> ${m.score} (${m.delta ?? 'new'}) ${m.note}`);
}

if (alerts.length) {
  writeFileSync('pending_alerts.json', JSON.stringify({
    generated_at: report.generated_at,
    alerts: alerts.map(formatAlert),
  }, null, 1));
  markAlerted(alerts, seen);
  stampFirstAlert(alerts.map((a) => a.pool), report.generated_at);
  console.log(`[scout] wrote pending_alerts.json (${alerts.length} alert(s), marked as seen)`);
}

// 24h outcome follow-up for previously alerted tokens
try {
  const snaps = existsSync('state/snapshots/snapshots.json')
    ? JSON.parse(readFileSync('state/snapshots/snapshots.json', 'utf8')) : [];
  const lines = buildOutcomes(report, firstAlertAt(), snaps);
  if (lines.length) {
    writeFileSync('pending_outcomes.json', JSON.stringify({
      generated_at: report.generated_at, lines: lines.map((l) => l.text),
    }, null, 1));
    markOutcomes(lines);
    console.log(`[scout] wrote pending_outcomes.json (${lines.length} follow-up(s))`);
  }
} catch (e) { console.log('[scout] outcomes skipped:', e.message); }
