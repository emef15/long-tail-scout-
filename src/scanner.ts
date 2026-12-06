// Long Tail Scout — core scanner engine (Node 22, stdlib only)
// Pipeline: megafilter -> security gate -> smart money -> momentum -> score
// Every number is traceable to a Coingecko API call (recorded in the report).
const KEY = process.env.CG_API_KEY;
if (!KEY) throw new Error('Set CG_API_KEY (see .env.example) — no API key is bundled with this repo.');
const BASE = 'https://pro-api.coingecko.com/api/v3';

let calls = [];
async function api(path, params = {}) {
  const qs = new URLSearchParams(params).toString();
  const url = `${BASE}${path}${qs ? '?' + qs : ''}`;
  const res = await fetch(url, { headers: { 'x-cg-pro-api-key': KEY } });
  const trace = { path, params, url, status: res.status, at: new Date().toISOString() };
  const j = await res.json().catch(() => ({}));
  calls.push({ ...trace, keys: Object.keys(j.data ?? {}) });
  if (!res.ok) throw Object.assign(new Error(j?.status?.error_message ?? `HTTP ${res.status} ${path}`), { trace });
  return j.data;
}

const n = (v) => Number(v ?? 0);
// networks to scan (env override, comma-separated). Each token carries its
// network id so users can filter by the chain they actually trade.
const NETWORKS = (process.env.SCOUT_NETWORKS ?? 'solana,base').split(',').map(s => s.trim()).filter(Boolean);
const P = { minReserve: 50000, minVol: 100000, minAgeH: 24, maxAgeH: 72, minTx: 500 };

// 1) discovery: fresh pools with liquidity + volume + activity + GT score
async function discover() {
  const seen = new Set<string>();
  const all: any[] = [];
  // fetch several pages sorted by newest so fresh pools on every chain get a chance
  for (let page = 1; page <= 3; page++) {
    const d = await api('/onchain/pools/megafilter', {
      networks: NETWORKS.join(','), reserve_in_usd_min: P.minReserve, h24_volume_usd_min: P.minVol,
      pool_created_hour_min: P.minAgeH, tx_count_min: P.minTx, checks: 'good_gt_score',
      sort: 'pool_created_at_desc', include: 'base_token', page: String(page),
    });
    for (const p of d ?? []) {
      if (!seen.has(p.id)) { seen.add(p.id); all.push(p); }
    }
  }
  return all.map((p) => {
    const a = p.attributes, tok = p.relationships?.base_token?.data?.id ?? '';
    const net = (p.relationships?.network?.data?.id ?? 'solana');
    return { pool: p.id, network: net, addr: tok.replace(new RegExp('^' + net + '_'), ''), name: a.name, created: a.pool_created_at,
      reserve: n(a.reserve_in_usd), vol24h: n(a.volume_usd?.h24), buys6h: n(a.transactions?.h6?.buys),
      sells6h: n(a.transactions?.h6?.sells), buyers6h: n(a.transactions?.h6?.buyers) };
  })
  // keep the board honest: only pools inside the fresh window, no blue-chip majors
  .filter((s: any) => {
    const ageH = s.created ? (Date.now() - Date.parse(s.created)) / 36e5 : Infinity;
    const base = s.name.split(' / ')[0].toUpperCase();
    return ageH <= P.maxAgeH && !MAJORS.has(base);
  })
  // Solana-first: solana pools ranked ahead of EVM chains
  .sort((a: any, b: any) => {
    const na = a.network === 'solana' ? 0 : 1, nb = b.network === 'solana' ? 0 : 1;
    return na - nb || Date.parse(b.created) - Date.parse(a.created);
  });
}

const MAJORS = new Set(['SOL', 'WSOL', 'WETH', 'ETH', 'USDC', 'USDT', 'WBTC', 'CBBTC', 'DAI', 'WBNB', 'BNB']);

// 2) security gate — per-network. Solana has mint/freeze authority + dev holding;
// EVM chains (base, bsc, ...) don't expose those fields, so the gate relies on
// GT score + holder distribution there (documented in the report per token).
async function security(addr, network) {
  const info = (await api(`/onchain/networks/${network}/tokens/${addr}/info`)).attributes ?? {};
  const gt = info.gt_score;
  const dist = info.holders?.distribution_percentage ?? {};
  const holders = await api(`/onchain/networks/${network}/tokens/${addr}/top_holders`, { holders: 20 });
  const hs = holders?.attributes?.holders ?? [];
  const nonLP = hs.filter((x) => x.label !== 'LP');
  const top10 = nonLP.slice(0, 10).reduce((s, x) => s + n(x.percentage), 0);
  const checks = { gt_score: gt, top10_excl_lp_pct: Math.round(top10 * 10) / 10,
    holders_top10_official: dist.top_10, holder_count: info.holders?.count,
    dev_holding_pct: n(info.developer_holding_percentage),
    mint_authority_revoked: info.mint_authority === 'no',
    freeze_authority_revoked: info.freeze_authority === 'no' };
  const evm = network !== 'solana';
  const pass = checks.gt_score >= 60 && checks.top10_excl_lp_pct <= 60 &&
    (evm || (checks.dev_holding_pct <= 10 && checks.mint_authority_revoked && checks.freeze_authority_revoked));
  return { checks, pass, gate_note: evm ? `${network}: authority fields not exposed on EVM — gate uses GT score + holder concentration` : null };
}

// 3) smart money — top traders + their wallet PnL labels
async function smartMoney(addr, network) {
  const traders = ((await api(`/onchain/networks/${network}/tokens/${addr}/top_traders`, { traders: 10, sort: 'realized_pnl_usd_desc' }))?.attributes?.traders) ?? [];
  let smart = 0, total = 0;
  for (const t of traders.slice(0, 5)) {
    total++;
    try {
      const pnl = (await api(`/onchain/wallets/${t.address}/pnl`, { networks: network }))?.attributes ?? {};
      const life = n(pnl.total_realized_pnl_usd);
      if (life > 10000) smart += t.realized_pnl_usd != null && n(t.realized_pnl_usd) > 0 ? 1 : 0;
    } catch { /* a wallet call failing must not kill the scan */ }
  }
  return { traders_sampled: total, smart_net_positive: smart };
}

// 4) score: weighted, every input traced
function score(s, m, sm) {
  const liq = Math.min(s.reserve / 250000, 1) * 25;
  const vol = Math.min(s.vol24h / 2000000, 1) * 25;
  const flow = s.buys6h + s.sells6h > 0 ? (s.buys6h / (s.buys6h + s.sells6h)) * 20 : 0;
  const gate = m.pass ? 15 : 0;
  const smart = sm.traders_sampled ? (sm.smart_net_positive / sm.traders_sampled) * 15 : 0;
  return Math.round((liq + vol + flow + gate + smart) * 10) / 10;
}

export async function scanOnce() {
  calls = [];
  const pools = await discover();
  const results = [];
  for (const s of pools.slice(0, 10)) {
    try {
      const sec = await security(s.addr, s.network);
      const sm = sec.pass ? await smartMoney(s.addr, s.network) : { traders_sampled: 0, smart_net_positive: 0 };
      results.push({ ...s, security: sec, smartMoney: sm, score: score(s, sec, sm),
        age_note: `created ${s.created} (window ${P.minAgeH}-${P.maxAgeH}h preferred, filter uses >=${P.minAgeH}h)` });
    } catch (e) { results.push({ ...s, error: String(e.message) }); }
  }
  results.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  return { generated_at: new Date().toISOString(), networks: NETWORKS, params: P, results, api_calls: calls };
}
