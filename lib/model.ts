// Token Radar's model, radar-2: one snapshot of the protocol universe in, one ranked board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and adds the
// pre-token protocols below the floor that the watchlist's own rule would keep: no token on record, and
// not a wrapped, staked or bridged product of a token that already trades. A protocol is pre-token
// when its record carries no token (no market cap, no CoinGecko id, no symbol); the snapshot's
// live-token protocols are kept apart and shown with the market's own values, never mixed into the
// ranked board.
//
// Implied value follows only from the snapshot's own figures, in three factors:
//
//   comparable = the median market-cap / TVL of the live protocols in the same category (at least
//                five comparables, else the median across all live protocols), clamped to 0.02..1.50.
//                A lending protocol is priced like lending protocols trade, a DEX like DEXs trade.
//   growth     = clamp(change_7d, -60, 120) per cent
//   growthMult = 1 + (growth / 100) x 0.5
//   maturity   = 0.6 + min(age_days, 1095) / 1095 x 0.4   (age_days unknown: 365)
//   implied    = max(1, round(tvl_usd x comparable x growthMult x maturity))
//
// No protocol name is ever special-cased: the same function scores every row, and the comparable
// table is computed from the snapshot at run time, never written by hand.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  comparable_min_comps: number;
  comparable_floor: number;
  comparable_cap: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
  comparable_min_comps: 5,
  comparable_floor: 0.02,
  comparable_cap: 1.5,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** One category's comparable multiple, as computed from the snapshot's live protocols. */
export interface Comparable {
  category: string;
  median: number;
  n: number;
}

/** The comparable table the model runs on: a global median and one row per priced category. */
export interface Comparables {
  global_median: number;
  global_n: number;
  by_category: Comparable[];
}

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    comparable_multiple: number;
    comparable_n: number;
    comparable_source: 'category' | 'global';
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with farm plans generated in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  comparable_multiple: number;
  comparable_n: number;
  comparable_source: 'category' | 'global';
  growth_multiplier: number;
  maturity_multiplier: number;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, the comparables, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  comparables: Comparables;
  watchlist: string[];
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The median of a sorted-ascending list, or null when it holds nothing. */
function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** The comparable table, computed from the snapshot's live protocols alone. */
export function buildComparables(snapshot: Snapshot, model: ModelConstants = MODEL): Comparables {
  const live = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.tvl_usd > 0);
  const global = medianOf(live.map((p) => p.mcap_usd! / p.tvl_usd)) ?? 0.25;
  const perCategory = new Map<string, number[]>();
  for (const p of live) {
    const key = p.category ?? 'Other';
    const list = perCategory.get(key) ?? [];
    list.push(p.mcap_usd! / p.tvl_usd);
    perCategory.set(key, list);
  }
  const byCategory: Comparable[] = [];
  for (const [category, ratios] of [...perCategory.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (ratios.length < model.comparable_min_comps) continue;
    const median = medianOf(ratios);
    if (median === null) continue;
    byCategory.push({ category, median: clampMultiple(median, model), n: ratios.length });
  }
  return { global_median: clampMultiple(global, model), global_n: live.length, by_category: byCategory };
}

/** A comparable multiple inside the model's band. */
function clampMultiple(value: number, model: ModelConstants): number {
  return Math.min(model.comparable_cap, Math.max(model.comparable_floor, value));
}

/** The multiple one protocol is priced at, and where it came from. */
export function comparableFor(
  protocol: SnapshotProtocol,
  comparables: Comparables,
): { multiple: number; n: number; source: 'category' | 'global' } {
  const row = comparables.by_category.find((c) => c.category === (protocol.category ?? 'Other'));
  if (row !== undefined) return { multiple: row.median, n: row.n, source: 'category' };
  return { multiple: comparables.global_median, n: comparables.global_n, source: 'global' };
}

/** The three multipliers and the implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  comparables: Comparables,
  model: ModelConstants = MODEL,
): {
  implied: number;
  comparable: number;
  comparableN: number;
  comparableSource: 'category' | 'global';
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  age: number | null;
} {
  const age = ageDays(asOf, protocol.listed_at);
  const comp = comparableFor(protocol, comparables);
  // The multiple the board and the page both use is the rounded one, so the page's recompute of
  // this row lands on the same number board.json carries.
  const multiple = round4(comp.multiple);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult =
    model.maturity_floor +
    (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const implied = Math.max(1, Math.round(protocol.tvl_usd * multiple * growthMult * maturityMult));
  return { implied, comparable: multiple, comparableN: comp.n, comparableSource: comp.source, growthPct, growthMult, maturityMult, age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A whole word wrapped, staked or staking anywhere in the name. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** A name that begins with an exchange's name. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Categories the watchlist's rule leaves out: wrapped, staked or bridged products of a token that trades. */
const WRAPPED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token, and not a wrapped, staked or bridged
 *  product of a protocol whose token already trades, by the watchlist's own rule. */
export function isRankable(p: SnapshotProtocol): boolean {
  return (
    isPreToken(p) &&
    !WRAPPED_CATEGORIES.has(p.category ?? '') &&
    !VERSIONED.test(p.name) &&
    !WRAPPED_WORD.test(p.name) &&
    !EXCHANGE_PREFIX.test(p.name)
  );
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const comparables = buildComparables(snapshot, model);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug, even one the snapshot no longer carries (it cannot, but
  // the board's coverage is the gate's row and is never gambled on a missing record).
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: pre-token protocols below the watchlist floor that the watchlist's own rule
  // would keep, by TVL. Never a replacement for a watchlist row: a chosen protocol stays chosen.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, comparables, model);
    return { p, v };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.v.age,
    implied_value_usd: s.v.implied,
    model: {
      comparable_multiple: round4(s.v.comparable),
      comparable_n: s.v.comparableN,
      comparable_source: s.v.comparableSource,
      growth_pct: s.v.growthPct,
      growth_multiplier: round4(s.v.growthMult),
      maturity_multiplier: round4(s.v.maturityMult),
      age_days: s.v.age,
    },
    farm_steps: farmSteps(s.p, s.v.age).map(stepText),
  }));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** What one transaction costs on the protocol's main chain. */
function gasFor(chain: string): { first: string; weekly: string; setup: string } {
  if (chain === 'Ethereum') {
    return { first: '$6 to $12 of gas for the first transaction', weekly: 'about $8 of gas a week', setup: '$8' };
  }
  return { first: 'under $1 of gas for the first transaction', weekly: 'under $1 of gas a week', setup: '$1' };
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain}, then borrow a small amount against it and repay the borrow.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  if (c.includes('chain')) return `Bridge $${capital} of USDC to ${chain} and use ${name}'s flagship app there.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The category's weekly action: the repeatable step that keeps the position counted. */
function weeklyFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'Adjust the position once a week: add or remove a little collateral, or borrow and repay a small amount.';
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return 'Swap a small amount through the pool or add a little liquidity once a week.';
  if (c.includes('bridge')) return 'Bridge a small amount each week and use it on the destination chain.';
  if (c.includes('staking') || c.includes('restak')) return 'Check the staking rewards each week and restake what has accrued.';
  if (c.includes('perpetual') || c.includes('derivative')) return 'Open and close one small position each week.';
  if (c.includes('prediction')) return 'Place one small market position each week.';
  if (c.includes('curator') || c.includes('allocator')) return 'Vote on a vault proposal or rebalance a small amount each week.';
  if (c.includes('rwa')) return 'Check the yield accrual each week and keep the position.';
  if (c.includes('insurance')) return 'Review the cover each week and renew it before it lapses.';
  if (c.includes('chain')) return "Use the chain's flagship app once a week, such as a swap or a deposit.";
  return 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.';
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time. The plan is derived from
 * the protocol's own record (category, chains, TVL, age), never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: gas.first,
      time: '5 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and about ${gas.setup} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: weeklyFor(p),
      cost: gas.weekly,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    comparable_multiple: row.model.comparable_multiple,
    comparable_n: row.model.comparable_n,
    comparable_source: row.model.comparable_source,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const comparables = buildComparables(snapshot, model);
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    comparables,
    watchlist: [...snapshot.watchlist],
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

/** A board's summary for the run log: counts, the top rows, and the category and chain spread. */
export interface BoardSummary {
  rows: number;
  watchlistRows: number;
  earlyRows: number;
  totalImpliedUsd: number;
  medianImpliedUsd: number;
  top: { rank: number; slug: string; name: string; impliedUsd: number }[];
  categories: { category: string; rows: number; totalImpliedUsd: number }[];
  chains: { chain: string; rows: number }[];
  bands: { band: string; rows: number; totalImpliedUsd: number }[];
  topTenShare: number;
  extremes: BoardExtremes;
}

/** The TVL band a protocol's TVL falls in, for the summary's spread. */
export function tvlBand(tvlUsd: number): string {
  if (tvlUsd >= 10_000_000_000) return '$10B+';
  if (tvlUsd >= 1_000_000_000) return '$1B-$10B';
  if (tvlUsd >= 100_000_000) return '$100M-$1B';
  return 'under $100M';
}

/** The share of a board's total implied value its top ten rows hold, 0..1. */
export function topTenShare(board: BoardRow[]): number {
  if (board.length === 0) return 0;
  const total = board.reduce((sum, r) => sum + r.implied_value_usd, 0);
  if (total <= 0) return 0;
  const topTen = board.slice(0, 10).reduce((sum, r) => sum + r.implied_value_usd, 0);
  return Math.round((topTen / total) * 1000) / 1000;
}

/** The board reduced to its summary: totals, the top five, and where the value sits. */
export function summarizeBoard(board: BoardRow[], snapshot: Snapshot): BoardSummary {
  const watchlistRows = board.filter((r) => snapshot.watchlist.includes(r.slug)).length;
  const earlyRows = board.length - watchlistRows;
  const implied = board.map((r) => r.implied_value_usd).sort((a, b) => a - b);
  const totalImpliedUsd = implied.reduce((sum, v) => sum + v, 0);
  const medianImpliedUsd = implied.length === 0 ? 0 : implied[Math.floor(implied.length / 2)]!;
  const top = board.slice(0, 5).map((r) => ({ rank: r.rank, slug: r.slug, name: r.name, impliedUsd: r.implied_value_usd }));
  const byCategory = new Map<string, { rows: number; totalImpliedUsd: number }>();
  for (const row of board) {
    const key = row.category ?? 'Other';
    const current = byCategory.get(key) ?? { rows: 0, totalImpliedUsd: 0 };
    current.rows += 1;
    current.totalImpliedUsd += row.implied_value_usd;
    byCategory.set(key, current);
  }
  const categories = [...byCategory.entries()]
    .map(([category, value]) => ({ category, rows: value.rows, totalImpliedUsd: value.totalImpliedUsd }))
    .sort((a, b) => b.totalImpliedUsd - a.totalImpliedUsd);
  const byChain = new Map<string, number>();
  for (const row of board) {
    for (const chain of row.chains) byChain.set(chain, (byChain.get(chain) ?? 0) + 1);
  }
  const chains = [...byChain.entries()]
    .map(([chain, rows]) => ({ chain, rows }))
    .sort((a, b) => b.rows - a.rows);
  const byBand = new Map<string, { rows: number; totalImpliedUsd: number }>();
  for (const row of board) {
    const band = tvlBand(row.tvl_usd);
    const current = byBand.get(band) ?? { rows: 0, totalImpliedUsd: 0 };
    current.rows += 1;
    current.totalImpliedUsd += row.implied_value_usd;
    byBand.set(band, current);
  }
  const bandOrder = ['$10B+', '$1B-$10B', '$100M-$1B', 'under $100M'];
  const bands = bandOrder
    .filter((band) => byBand.has(band))
    .map((band) => ({ band, rows: byBand.get(band)!.rows, totalImpliedUsd: byBand.get(band)!.totalImpliedUsd }));
  return {
    rows: board.length,
    watchlistRows,
    earlyRows,
    totalImpliedUsd,
    medianImpliedUsd,
    top,
    categories,
    chains,
    bands,
    topTenShare: topTenShare(board),
    extremes: boardExtremes(board),
  };
}

/** The category holding the most implied value, or null when the board is empty. */
export function topCategory(summary: BoardSummary): { category: string; rows: number; totalImpliedUsd: number } | null {
  return summary.categories.length === 0 ? null : summary.categories[0]!;
}

/** The chain the most ranked protocols name, or null when the board is empty. */
export function topChain(summary: BoardSummary): { chain: string; rows: number } | null {
  return summary.chains.length === 0 ? null : summary.chains[0]!;
}

/** The board's extremes: the highest and lowest implied values, and the oldest and newest listings. */
export interface BoardExtremes {
  highest: { slug: string; name: string; impliedUsd: number } | null;
  lowest: { slug: string; name: string; impliedUsd: number } | null;
  oldest: { slug: string; name: string; ageDays: number } | null;
  newest: { slug: string; name: string; ageDays: number } | null;
}

/** The board's extremes, from its rows alone. */
export function boardExtremes(board: BoardRow[]): BoardExtremes {
  if (board.length === 0) return { highest: null, lowest: null, oldest: null, newest: null };
  const byImplied = [...board].sort((a, b) => b.implied_value_usd - a.implied_value_usd);
  const highest = byImplied[0]!;
  const lowest = byImplied[byImplied.length - 1]!;
  const dated = board.filter((r) => r.age_days !== null).sort((a, b) => (b.age_days ?? 0) - (a.age_days ?? 0));
  const oldest = dated.length === 0 ? null : dated[0]!;
  const newest = dated.length === 0 ? null : dated[dated.length - 1]!;
  return {
    highest: { slug: highest.slug, name: highest.name, impliedUsd: highest.implied_value_usd },
    lowest: { slug: lowest.slug, name: lowest.name, impliedUsd: lowest.implied_value_usd },
    oldest: oldest === null ? null : { slug: oldest.slug, name: oldest.name, ageDays: oldest.age_days! },
    newest: newest === null ? null : { slug: newest.slug, name: newest.name, ageDays: newest.age_days! },
  };
}

/** A board summary as lines for the run log, most valuable first. */
export function formatSummary(summary: BoardSummary): string[] {
  const lines: string[] = [];
  lines.push(
    `board: ${summary.rows} rows (${summary.watchlistRows} watchlist, ${summary.earlyRows} early), ` +
      `$${summary.totalImpliedUsd.toLocaleString('en-US')} implied in total, ` +
      `median $${summary.medianImpliedUsd.toLocaleString('en-US')}`,
  );
  for (const entry of summary.top) {
    lines.push(`  #${entry.rank} ${entry.name} (${entry.slug}): $${entry.impliedUsd.toLocaleString('en-US')}`);
  }
  const leadingCategory = topCategory(summary);
  if (leadingCategory !== null) {
    lines.push(
      `  leading category: ${leadingCategory.category} (${leadingCategory.rows} rows, ` +
        `$${leadingCategory.totalImpliedUsd.toLocaleString('en-US')} implied)`,
    );
  }
  const leadingChain = topChain(summary);
  if (leadingChain !== null) {
    lines.push(`  leading chain: ${leadingChain.chain} (${leadingChain.rows} rows)`);
  }
  const categoryList = summary.categories
    .slice(0, 5)
    .map((c) => `${c.category} ${c.rows}`)
    .join(', ');
  if (categoryList.length > 0) lines.push(`  top categories: ${categoryList}`);
  const chainList = summary.chains
    .slice(0, 5)
    .map((c) => `${c.chain} ${c.rows}`)
    .join(', ');
  if (chainList.length > 0) lines.push(`  top chains: ${chainList}`);
  const bandList = summary.bands
    .map((b) => `${b.band} ${b.rows} rows ($${b.totalImpliedUsd.toLocaleString('en-US')})`)
    .join(', ');
  if (bandList.length > 0) lines.push(`  by TVL: ${bandList}`);
  lines.push(`  top ten hold ${(summary.topTenShare * 100).toFixed(1)}% of the board's implied value`);
  const extremes = summary.extremes;
  if (extremes.lowest !== null) {
    lines.push(`  lowest implied: ${extremes.lowest.name} (${extremes.lowest.slug}): $${extremes.lowest.impliedUsd.toLocaleString('en-US')}`);
  }
  if (extremes.oldest !== null) {
    lines.push(`  oldest listing: ${extremes.oldest.name} (${extremes.oldest.slug}), ${extremes.oldest.ageDays} days`);
  }
  if (extremes.newest !== null) {
    lines.push(`  newest listing: ${extremes.newest.name} (${extremes.newest.slug}), ${extremes.newest.ageDays} days`);
  }
  return lines;
}
