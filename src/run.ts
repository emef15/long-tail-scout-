// Long Tail Scout — CLI runner: one scan, report to stdout + report.json
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scanOnce } from './scanner.ts';

const report = await scanOnce();
// resolve report.json relative to this file's repo root — works on any machine
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
writeFileSync(`${repoRoot}report.json`, JSON.stringify(report, null, 1));
console.log(`scan ${report.generated_at}: ${report.results.length} pools scanned, ${report.api_calls.length} api calls traced\n`);
for (const r of report.results) {
  const g = r.security?.checks;
  console.log(`[${r.score ?? 'ERR'}] ${r.name} | liq $${Math.round(r.reserve).toLocaleString()} | vol $${Math.round(r.vol24h).toLocaleString()} | buys/sells 6h ${r.buys6h}/${r.sells6h} | gate ${r.security?.pass ? 'PASS' : 'fail'}${g ? ` (gt ${g.gt_score}, top10 ${g.top10_excl_lp_pct}%)` : ''} | smart ${r.smartMoney?.smart_net_positive}/${r.smartMoney?.traders_sampled ?? '-'}${r.error ? ' | ' + r.error : ''}`);
}
