// Long Tail Scout — one scan + alert evaluation. Writes report.json and,
// when new high-signal tokens appear, appends them to pending_alerts.json
// for delivery (the notifier side is environment-specific; the scout only
// records WHAT should be alerted, it never sends on its own).
import { scanOnce } from './scanner.ts';
import { pickAlerts, markAlerted, formatAlert, loadSeen, saveSeen } from './alerts.ts';
import { writeFileSync, mkdirSync } from 'node:fs';

const report = await scanOnce();
mkdirSync('state', { recursive: true });
writeFileSync('report.json', JSON.stringify(report, null, 1));
const seen = loadSeen();
const alerts = pickAlerts(report, seen);

console.log(`[scout] ${report.results.length} tokens scanned, ${alerts.length} new alert(s)`);
for (const r of report.results) {
  const gate = r.security?.pass ? 'PASS' : 'FAIL';
  console.log(`[${r.score ?? '-'}] ${r.name} | gate ${gate} | liq $${Math.round(r.reserve).toLocaleString('en-US')} | smart ${r.smartMoney?.smart_net_positive ?? '-'}/${r.smartMoney?.traders_sampled ?? 0}`);
}

if (alerts.length) {
  writeFileSync('pending_alerts.json', JSON.stringify({
    generated_at: report.generated_at,
    alerts: alerts.map(formatAlert),
  }, null, 1));
  markAlerted(alerts, seen);
  console.log(`[scout] wrote pending_alerts.json (${alerts.length} alert(s), marked as seen)`);
}
