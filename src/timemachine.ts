// Long Tail Scout — time machine
// Every scan is archived as a snapshot. Because the cron runs every 4h, each
// token accumulates a timeline: score movement, gate flips, smart money entries.
// All data comes from the same traced Coingecko API calls as the live scan.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';

const SNAP_DIR = process.env.SCOUT_SNAP_DIR ?? '/home/agentuser/longtail/scout/state/snapshots';

function loadSnapshots() {
  if (!existsSync(`${SNAP_DIR}/snapshots.json`)) return [];
  try { return JSON.parse(readFileSync(`${SNAP_DIR}/snapshots.json`, 'utf8')); } catch { return []; }
}

function saveSnapshots(snaps) {
  mkdirSync(SNAP_DIR, { recursive: true });
  writeFileSync(`${SNAP_DIR}/snapshots.json`, JSON.stringify(snaps, null, 1));
}

// compact per-scan record: one row per passing token + scan meta
export function archiveScan(report) {
  const snaps = loadSnapshots();
  snaps.push({
    at: report.generated_at,
    pools: report.results.map((r) => ({
      pool: r.pool, name: r.name, score: r.score ?? null,
      gate: r.security?.pass ?? null,
      gt: r.security?.checks?.gt_score ?? null,
      smart: r.smartMoney ? `${r.smartMoney.smart_net_positive}/${r.smartMoney.traders_sampled}` : null,
      reserve: r.reserve ?? null, vol24h: r.vol24h ?? null,
      buys6h: r.buys6h ?? null, sells6h: r.sells6h ?? null,
    })),
  });
  // keep 6 weeks of history (42 scans at 4h cadence)
  saveSnapshots(snaps.slice(-42));
  return snaps.length;
}

// timeline for one token pool across all archived scans
export function timeline(poolId, snaps = loadSnapshots()) {
  return snaps
    .filter((s) => s.pools.some((p) => p.pool === poolId))
    .map((s) => {
      const p = s.pools.find((x) => x.pool === poolId);
      return { at: s.at, score: p.score, gate: p.gate, gt: p.gt, smart: p.smart,
        reserve: p.reserve, vol24h: p.vol24h, buys6h: p.buys6h, sells6h: p.sells6h };
    });
}

// the interesting story: biggest score movers between the two most recent scans
export function movers(snaps = loadSnapshots()) {
  if (snaps.length < 2) return { movers: [], note: 'need >=2 archived scans' };
  const prev = new Map(snaps.at(-2).pools.map((p) => [p.pool, p]));
  const now = snaps.at(-1).pools;
  const out = [];
  for (const p of now) {
    const q = prev.get(p.pool);
    if (!q) { out.push({ ...p, delta: null, note: 'new in latest scan' }); continue; }
    const delta = p.score != null && q.score != null ? Math.round((p.score - q.score) * 10) / 10 : null;
    let note = '';
    if (q.gate === false && p.gate === true) note = 'security gate FLIPPED TO PASS';
    if (q.smart && p.smart && q.smart !== p.smart) note = (note ? note + ' · ' : '') + `smart money ${q.smart} -> ${p.smart}`;
    out.push({ ...p, delta, prevScore: q.score, note });
  }
  out.sort((a, b) => (b.delta ?? -99) - (a.delta ?? -99));
  return { movers: out, compared: [snaps.at(-2).at, snaps.at(-1).at] };
}

// full time-machine payload for the dashboard
export function timeMachine(report) {
  const snaps = loadSnapshots();
  return {
    scans_archived: snaps.length,
    movers: movers(snaps),
    timelines: Object.fromEntries(
      (report.results ?? []).map((r) => [r.pool, timeline(r.pool, snaps)])),
    source: 'archived from the same traced Coingecko API calls as the live scan',
  };
}
