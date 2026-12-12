// Token Radar's model, radar-3: one snapshot of the protocol universe in, one ranked board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and adds the
// pre-token protocols below the floor that the watchlist's own rule would keep: no token on record,
// and not a wrapped, staked or bridged product of a token that already trades. Every other protocol
// in the snapshot is accounted for in a named lane (live-token, priced at the market's own value,
// or set aside with its reason and a model price), never silently dropped.
//
// Implied value is an expected value, fitted on the peers' record (lib/fit.ts):
//
//   launch value  = 10 ^ (a + b * log10(tvl_usd)), least squares on the protocols that already
//                   trade. Category offsets, a growth term, an age term and a quadratic size term
//                   were each tested under two holdouts and dropped; a noise placebo fails both.
//   launch odds   = forward odds of a token within one year given none so far, from a logistic
//                   fit of P(has token | size, growth, age, category) over all 758 protocols.
//   implied       = max(1, round(launch value x launch odds))
//
// No protocol name is ever special-cased: the same functions score every row, and both fits are
// computed from the snapshot at run time, never written by hand. The validation that kept and
// dropped each term ships in the data, so the page shows the tests beside the board. Every row
// also carries a rank interval from 200 peer-resampling refits of both models and a size-versus-
// odds split of its value against the median ranked row, so a fragile rank and a one-legged
// value are visible on the board, not hidden behind the point estimate.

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

import { BOOTSTRAP_REPS, bootstrapRanks, fitRadar3, forwardOdds, launchValue, type BootstrapSummary, type Radar3, type Validation } from './fit.ts';
import { FARM_ASSUMPTIONS, farmPlan, farmVerdict, type FarmBlock } from './farm.ts';

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-3';

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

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
    launch_value_usd: number;
    odds_1y: number;
    expected_value_usd: number;
    /** Rank uncertainty over 200 bootstrap refits (lib/fit.ts): the 80% interval and median. */
    rank_p10: number;
    rank_p50: number;
    rank_p90: number;
    ev_p10_usd: number;
    ev_p90_usd: number;
    top10_share: number;
    /** What moves this row's value against the median ranked row: size and odds multipliers. */
    size_x: number;
    odds_x: number;
  };
  farm: FarmBlock;
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with the farm verdict and plan the board carries. */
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
  launch_value_usd: number;
  odds_1y: number;
  rank_p10: number;
  rank_p50: number;
  rank_p90: number;
  ev_p10_usd: number;
  ev_p90_usd: number;
  top10_share: number;
  size_x: number;
  odds_x: number;
  farm: FarmBlock;
  farm_steps: string[];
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

/** One protocol outside the ranked board, in its named lane with the reason it sits there. */
export interface LaneRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  lane: 'live-token' | 'set-aside';
  reason: string;
  launch_value_usd: number | null;
  odds_1y: number | null;
}

/** The fitted model as the page states it: coefficients to recompute with, and the tests. */
export interface FitBlock {
  intercept: number;
  size_coef: number;
  peers: number;
  median_age: number;
  odds_weights: number[];
  odds_categories: string[];
  validation: Validation;
  /** The bootstrap behind every row's rank interval: repetitions, coverage, median width. */
  bootstrap: BootstrapSummary;
  /** The median ranked row the drivers are measured against, so the page recomputes them. */
  drivers: {
    lt_median: number;
    logodds_median: number;
    median_launch_usd: number;
    median_odds: number;
  };
}

/** One protocol of the shipped universe, compact: [slug, category, tvl, change_7d, mcap, age_days,
 *  pre_token]. The page refits the model from these rows with dashboard/fit.js, the same fitting code. */
export type UniverseRow = [string, string | null, number, number | null, number | null, number | null, number];

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  fit: FitBlock;
  farm_assumptions: typeof FARM_ASSUMPTIONS;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  protocol_total: number;
  watchlist: string[];
  rows: RadarRow[];
  live: LiveRow[];
  lanes: LaneRow[];
  universe: UniverseRow[];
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

/** One protocol's expected value under radar-3: fitted launch value x forward launch odds. */
export function expectedValue(fit: Radar3, p: SnapshotProtocol, asOf: string): { launch: number; odds: number; ev: number } {
  const launch = launchValue(fit.value, p, asOf);
  const odds = forwardOdds(fit.odds, p, asOf);
  return { launch, odds, ev: Math.max(1, Math.round(launch * odds)) };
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
export function buildBoard(snapshot: Snapshot, fit: Radar3): BoardRow[] {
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
    const v = expectedValue(fit, p, snapshot.as_of);
    return { p, v, age: ageDays(snapshot.as_of, p.listed_at) };
  });
  scored.sort((a, b) => b.v.ev - a.v.ev || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  // Rank uncertainty and value drivers, from the ranked list itself. The bootstrap refits both
  // models on peer resamples (lib/fit.ts); the drivers split each row's log expected value
  // against the median ranked row into a size part (the fitted curve at its TVL) and an odds
  // part, computed from the shipped launch and odds figures so the page recomputes them exactly.
  const { intervals } = bootstrapRanks(snapshot, fit, scored.map((s) => s.p));
  const lts = scored.map((s) => Math.log10(Math.max(s.p.tvl_usd, 1)));
  const logOdds = scored.map((s) => Math.log10(Math.max(round4(s.v.odds), 1e-9)));
  const medianOf = (arr: number[]): number => [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)]!;
  const ltMedian = medianOf(lts);
  const logOddsMedian = medianOf(logOdds);

  return scored.map((s, i) => {
    const plan = farmPlan(s.p, s.age, s.v.ev, round4(s.v.odds), snapshot.as_of);
    const iv = intervals.get(s.p.slug)!;
    return {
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
      age_days: s.age,
      implied_value_usd: s.v.ev,
      model: {
        launch_value_usd: Math.round(s.v.launch),
        odds_1y: round4(s.v.odds),
        expected_value_usd: s.v.ev,
        rank_p10: iv.rank_p10,
        rank_p50: iv.rank_p50,
        rank_p90: iv.rank_p90,
        ev_p10_usd: iv.ev_p10,
        ev_p90_usd: iv.ev_p90,
        top10_share: iv.top10_share,
        size_x: round3(10 ** (fit.value.sizeCoef * (lts[i]! - ltMedian))),
        odds_x: round3(10 ** (logOdds[i]! - logOddsMedian)),
      },
      farm: plan.farm,
      farm_steps: plan.steps,
    };
  });
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round3 = (n: number): number => Math.round(n * 1e3) / 1e3;

/** The driver medians of a built board, recomputed from its shipped figures: the page's copy. */
export function driverMedians(board: BoardRow[], fit: Radar3): FitBlock['drivers'] {
  const medianOf = (arr: number[]): number => [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)]!;
  const lt = medianOf(board.map((r) => Math.log10(Math.max(r.tvl_usd, 1))));
  const lo = medianOf(board.map((r) => Math.log10(Math.max(r.model.odds_1y, 1e-9))));
  return {
    lt_median: lt,
    logodds_median: lo,
    median_launch_usd: Math.round(10 ** (fit.value.intercept + fit.value.sizeCoef * lt)),
    median_odds: round4(10 ** lo),
  };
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

/** A board row's compact form for data.js, carrying the same farm verdict and plan as board.json. */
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
    launch_value_usd: row.model.launch_value_usd,
    odds_1y: row.model.odds_1y,
    rank_p10: row.model.rank_p10,
    rank_p50: row.model.rank_p50,
    rank_p90: row.model.rank_p90,
    ev_p10_usd: row.model.ev_p10_usd,
    ev_p90_usd: row.model.ev_p90_usd,
    top10_share: row.model.top10_share,
    size_x: row.model.size_x,
    odds_x: row.model.odds_x,
    farm: row.farm,
    farm_steps: row.farm_steps,
  };
}

/** Why a pre-token protocol sits outside the ranked board, in the watchlist rule's own terms. */
function setAsideReason(p: SnapshotProtocol): string {
  if (WRAPPED_CATEGORIES.has(p.category ?? '')) return `a ${p.category} product of a token that already trades`;
  if (VERSIONED.test(p.name)) return 'a versioned pool of another protocol';
  if (WRAPPED_WORD.test(p.name)) return 'a wrapped or staked product of a token that already trades';
  if (EXCHANGE_PREFIX.test(p.name)) return "an exchange's own product";
  return 'outside the board rule';
}

/** Every protocol the board does not rank, in its lane: live-token at the market's value, or set
 *  aside with its reason and the model's price. Board rows plus lanes account for all 758. */
export function buildLanes(snapshot: Snapshot, fit: Radar3, boardSlugs: Set<string>): LaneRow[] {
  const lanes: LaneRow[] = [];
  for (const p of snapshot.protocols) {
    if (boardSlugs.has(p.slug)) continue;
    if (!isPreToken(p)) {
      lanes.push({
        slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd,
        lane: 'live-token', reason: 'its token already trades', launch_value_usd: null, odds_1y: null,
      });
    } else {
      const v = expectedValue(fit, p, snapshot.as_of);
      lanes.push({
        slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd,
        lane: 'set-aside', reason: setAsideReason(p),
        launch_value_usd: Math.round(v.launch), odds_1y: round4(v.odds),
      });
    }
  }
  lanes.sort((a, b) => (a.lane < b.lane ? -1 : a.lane > b.lane ? 1 : b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1)));
  return lanes;
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const fit = fitRadar3(snapshot);
  const board = buildBoard(snapshot, fit);
  const live = liveRows(snapshot);
  const lanes = buildLanes(snapshot, fit, new Set(board.map((r) => r.slug)));
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    fit: {
      intercept: fit.value.intercept,
      size_coef: fit.value.sizeCoef,
      peers: fit.value.peers,
      median_age: fit.odds.medianAge,
      odds_weights: fit.odds.weights,
      odds_categories: fit.odds.categories,
      validation: fit.validation,
      bootstrap: {
        reps: BOOTSTRAP_REPS,
        coverage: Math.round((board.filter((r) => r.rank >= r.model.rank_p10 && r.rank <= r.model.rank_p90).length / board.length) * 10000) / 10000,
        median_width: [...board.map((r) => r.model.rank_p90 - r.model.rank_p10)].sort((a, b) => a - b)[Math.floor(board.length / 2)]!,
      },
      drivers: driverMedians(board, fit),
    },
    farm_assumptions: FARM_ASSUMPTIONS,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    protocol_total: snapshot.protocols.length,
    watchlist: [...snapshot.watchlist],
    rows: board.map(radarRow),
    live,
    lanes,
    universe: snapshot.protocols.map((p): UniverseRow => [
      p.slug, p.category, p.tvl_usd, p.change_7d, p.mcap_usd, ageDays(snapshot.as_of, p.listed_at), isPreToken(p) ? 1 : 0,
    ]),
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
    // The farm verdict must recompute from the row's own numbers under the stated assumptions.
    const again = farmVerdict(r.implied_value_usd, r.tvl_usd, r.chains[0] ?? 'its main chain', r.age_days);
    if (again.verdict !== r.farm.verdict || again.capital_usd !== r.farm.capital_usd || again.farmers_est !== r.farm.farmers_est) {
      return `${r.slug} farm verdict does not recompute: board says ${r.farm.verdict} at $${r.farm.capital_usd}, recomputation says ${again.verdict} at $${again.capital_usd}`;
    }
    if (Math.abs(again.net_usd - r.farm.net_usd) > 0.01 || Math.abs(again.break_even_pool_share - r.farm.break_even_pool_share) > 0.0001) {
      return `${r.slug} farm arithmetic does not recompute: net ${r.farm.net_usd} vs ${again.net_usd}`;
    }
    // The rank interval and the value drivers must be sane against the board they sit on.
    const m = r.model;
    if (!(m.rank_p10 >= 1 && m.rank_p10 <= m.rank_p50 && m.rank_p50 <= m.rank_p90 && m.rank_p90 <= board.length)) {
      return `${r.slug} rank interval ${m.rank_p10}-${m.rank_p50}-${m.rank_p90} is not inside 1..${board.length}`;
    }
    if (!(m.ev_p10_usd >= 1 && m.ev_p10_usd <= m.ev_p90_usd)) return `${r.slug} EV interval ${m.ev_p10_usd}..${m.ev_p90_usd} is inverted`;
    if (!(m.top10_share >= 0 && m.top10_share <= 1)) return `${r.slug} top10_share ${m.top10_share} is outside 0..1`;
    if (!(m.size_x > 0 && m.odds_x > 0)) return `${r.slug} drivers size_x ${m.size_x} odds_x ${m.odds_x} must be positive`;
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
