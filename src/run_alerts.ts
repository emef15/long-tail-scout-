// Long Tail Scout — one scan + alert evaluation + time machine archive.
// Writes report.json (live board) and tm.json (time machine payload for the
// dashboard). New high-signal tokens go to pending_alerts.json for delivery.
import { scanOnce } from './scanner.ts';
import { pickAlerts, markAlerted, formatAlert, loadSeen, saveSeen } from './alerts.ts';
import { archiveScan, timeMachine } from './timemachine.ts';
import { writeFileSync, mkdirSync } from 'node:fs';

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
  console.log(`[scout] wrote pending_alerts.json (${alerts.length} alert(s), marked as seen)`);
}
