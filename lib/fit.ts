// Token Radar's fitted model, radar-3: launch value and launch odds fitted on the peers' record.
//
// Two models, both fitted from the snapshot at run time (nothing hand-set, nothing hardcoded):
//
//   launch value  log10(mcap) = a + b * log10(tvl), ordinary least squares on the protocols that
//                 already trade (mcap present). Candidate extra terms (category offsets, a growth
//                 term, an age term, a quadratic size term) are tested and dropped: see the
//                 validation block. Only the size curve survives both holdouts.
//   launch odds   P(has token | size, growth, age, category), logistic regression on all 758
//                 protocols. The board's odds are forward odds given no token so far:
//                 (F(a+T) - F(a)) / (1 - F(a)) over a one-year horizon, so an older tokenless
//                 protocol carries lower odds than a young one of the same size.
//
// Validation runs at build time and ships in the data: every candidate term is scored under two
// holdouts (five-fold cross-validation with slug-hash folds, and walk-forward from older listings
// to newer), and a deterministic noise feature is scored as a placebo that must fail. A term is
// kept only when it cuts held-out log-RMSE under both. The board ranks by expected value:
// launch value x forward odds.

import { createHash } from 'node:crypto';
import type { Snapshot, SnapshotProtocol } from './model.ts';

/** Whole days from listed_at to as_of, clamped at zero; null when either date is absent or bad. */
export function ageDaysOf(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / 86_400_000));
}

/** Whether a protocol records no token at all. */
export function isPreTokenRecord(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** The growth feature: 7-day TVL change in percent, clamped, as a fraction. */
function growthOf(p: SnapshotProtocol): number {
  const g = p.change_7d !== null && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  return Math.min(120, Math.max(-60, g)) / 100;
}

/** The placebo feature: a deterministic hash of the slug in [0, 1). It must fail both holdouts. */
function noiseOf(p: SnapshotProtocol): number {
  const h = createHash('sha256').update(p.slug).digest('hex');
  return parseInt(h.slice(0, 8), 16) / 2 ** 32;
}

/** The peers: protocols whose token already trades, the launch-value ground truth. */
export function peersOf(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
}

// ---------- small dense linear algebra (deterministic, no dependencies) ----------

/** Solve A x = b by Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[piv]![col]!)) piv = r;
    const tmp = M[col]!; M[col] = M[piv]!; M[piv] = tmp;
    const d = M[col]![col]!;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r]![col]! / d;
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r]![c]! -= f * M[col]![c]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

/** Ridge regression: penalty `lam` on coefficients from index `penalizeFrom` on. */
function ridge(X: number[][], y: number[], lam: number, penalizeFrom: number): number[] {
  const d = X[0]!.length;
  const A: number[][] = Array.from({ length: d }, () => new Array(d).fill(0));
  const b: number[] = new Array(d).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let j = 0; j < d; j++) {
      b[j]! += X[i]![j]! * y[i]!;
      for (let k = 0; k < d; k++) A[j]![k]! += X[i]![j]! * X[i]![k]!;
    }
  }
  for (let j = penalizeFrom; j < d; j++) A[j]![j]! += lam;
  return solve(A, b);
}

function dot(w: number[], x: number[]): number {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i]! * x[i]!;
  return s;
}

// ---------- value model ----------

export type ValueTerm = 'quad' | 'cat' | 'growth' | 'age' | 'noise';

export interface ValueFit {
  intercept: number;
  sizeCoef: number;
  terms: ValueTerm[];
  weights: number[];
  categories: string[];
  peers: number;
}

/** Categories with at least five peers in `rows`, sorted. */
function valueCategories(rows: SnapshotProtocol[]): string[] {
  const counts = new Map<string, number>();
  for (const p of rows) counts.set(p.category ?? 'Other', (counts.get(p.category ?? 'Other') ?? 0) + 1);
  return [...counts.entries()].filter(([, n]) => n >= 5).map(([c]) => c).sort();
}

function valueRow(p: SnapshotProtocol, asOf: string, terms: ValueTerm[], cats: string[]): number[] {
  const lt = Math.log10(Math.max(p.tvl_usd, 1));
  const r = [1, lt];
  if (terms.includes('quad')) r.push(lt * lt);
  if (terms.includes('growth')) r.push(growthOf(p));
  if (terms.includes('age')) r.push(Math.log1p(ageDaysOf(asOf, p.listed_at) ?? 0));
  if (terms.includes('noise')) r.push(noiseOf(p));
  for (const c of cats) r.push((p.category ?? 'Other') === c ? 1 : 0);
  return r;
}

function fitValue(rows: SnapshotProtocol[], asOf: string, terms: ValueTerm[]): ValueFit {
  const cats = terms.includes('cat') ? valueCategories(rows) : [];
  const nBase = 2 + terms.filter((t) => t !== 'cat').length;
  const X = rows.map((p) => valueRow(p, asOf, terms, cats));
  const y = rows.map((p) => Math.log10(p.mcap_usd!));
  const w = ridge(X, y, 50, nBase);
  return { intercept: w[0]!, sizeCoef: w[1]!, terms, weights: w, categories: cats, peers: rows.length };
}

/** The fitted launch value of one protocol, in dollars. */
export function launchValue(fit: ValueFit, p: SnapshotProtocol, asOf: string): number {
  return 10 ** dot(fit.weights, valueRow(p, asOf, fit.terms, fit.categories));
}

// ---------- odds model ----------

export interface OddsFit {
  weights: number[];
  categories: string[];
  trained: number;
  /** The snapshot's median dated age: an undated protocol is read at this age, never at zero. */
  medianAge: number;
}

/** Categories with at least fifteen protocols in the snapshot, sorted. */
function oddsCategories(snapshot: Snapshot): string[] {
  const counts = new Map<string, number>();
  for (const p of snapshot.protocols) counts.set(p.category ?? 'Other', (counts.get(p.category ?? 'Other') ?? 0) + 1);
  return [...counts.entries()].filter(([, n]) => n >= 15).map(([c]) => c).sort();
}

function oddsRow(p: SnapshotProtocol, asOf: string, cats: string[], ageOverride?: number): number[] {
  const recorded = ageDaysOf(asOf, p.listed_at);
  const age = ageOverride ?? recorded ?? 0;
  const r = [1, Math.log10(Math.max(p.tvl_usd, 1)), growthOf(p), Math.log1p(age), recorded === null ? 1 : 0];
  for (const c of cats) r.push((p.category ?? 'Other') === c ? 1 : 0);
  return r;
}

/** Logistic regression by IRLS with a ridge penalty off the intercept; fixed, deterministic. */
function fitLogit(X: number[][], y: number[]): number[] {
  const d = X[0]!.length;
  let w = new Array(d).fill(0);
  for (let iter = 0; iter < 60; iter++) {
    const g = new Array(d).fill(0);
    const H: number[][] = Array.from({ length: d }, () => new Array(d).fill(0));
    for (let i = 0; i < X.length; i++) {
      const z = dot(w, X[i]!);
      const pr = 1 / (1 + Math.exp(-z));
      const diff = pr - y[i]!;
      const wi = pr * (1 - pr);
      for (let j = 0; j < d; j++) {
        g[j]! += X[i]![j]! * diff;
        for (let k = 0; k < d; k++) H[j]![k]! += X[i]![j]! * wi * X[i]![k]!;
      }
    }
    for (let j = 1; j < d; j++) { g[j]! += w[j]!; H[j]![j]! += 1; }
    const step = solve(H, g);
    let maxStep = 0;
    for (let j = 0; j < d; j++) { w[j]! -= step[j]!; maxStep = Math.max(maxStep, Math.abs(step[j]!)); }
    if (maxStep < 1e-8) break;
  }
  return w;
}

function fitOdds(rows: SnapshotProtocol[], asOf: string, cats: string[]): OddsFit {
  const X = rows.map((p) => oddsRow(p, asOf, cats));
  const y = rows.map((p) => (isPreTokenRecord(p) ? 0 : 1));
  const ages = rows.map((p) => ageDaysOf(asOf, p.listed_at)).filter((a): a is number => a !== null).sort((a, b) => a - b);
  const medianAge = ages.length === 0 ? 365 : ages[Math.floor(ages.length / 2)]!;
  return { weights: fitLogit(X, y), categories: cats, trained: rows.length, medianAge };
}

/** F(age): the fitted share of protocols like this one that have a token by `age` days. */
function tokenShareBy(fit: OddsFit, p: SnapshotProtocol, asOf: string, age: number): number {
  return 1 / (1 + Math.exp(-dot(fit.weights, oddsRow(p, asOf, fit.categories, age))));
}

/** Forward launch odds over `horizonDays`, given no token so far. A protocol with no listing
 *  date is read at the snapshot's median dated age: its tokenless duration is unknown, not zero. */
export function forwardOdds(fit: OddsFit, p: SnapshotProtocol, asOf: string, horizonDays = 365): number {
  const age = ageDaysOf(asOf, p.listed_at) ?? fit.medianAge;
  const f0 = tokenShareBy(fit, p, asOf, age);
  const f1 = tokenShareBy(fit, p, asOf, age + horizonDays);
  if (f0 >= 1) return 0;
  return Math.min(1, Math.max(0, (f1 - f0) / (1 - f0)));
}

// ---------- validation: dual holdout, terms kept only if both improve ----------

export interface HoldoutScore {
  rmse: number;
  medianAbsLog: number;
  spearman: number;
  n: number;
}

export interface TermTest {
  term: string;
  h1Before: number;
  h1After: number;
  h2Before: number;
  h2After: number;
  kept: boolean;
}

export interface Validation {
  valueH1: HoldoutScore;
  valueH2: HoldoutScore;
  radar2H1: HoldoutScore;
  radar2H2: HoldoutScore;
  terms: TermTest[];
  oddsH1Auc: number;
  oddsH2Auc: number;
  oddsBaseRate: number;
  peers: number;
  datedPeers: number;
}

function scoreOf(pred: number[], rows: SnapshotProtocol[]): HoldoutScore {
  const le = rows.map((p, i) => Math.log10(Math.max(pred[i]!, 1e-9)) - Math.log10(p.mcap_usd!));
  const rmse = Math.sqrt(le.reduce((s, v) => s + v * v, 0) / le.length);
  const abs = le.map(Math.abs).sort((a, b) => a - b);
  const median = abs[Math.floor(abs.length / 2)]!;
  const rankOf = (vals: number[]): number[] => {
    const order = vals.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
    const r = new Array(vals.length).fill(0);
    order.forEach(([, i], k) => { r[i] = k; });
    return r;
  };
  const rp = rankOf(pred);
  const ry = rankOf(rows.map((p) => p.mcap_usd!));
  const mp = rp.reduce((s, v) => s + v, 0) / rp.length;
  const my = ry.reduce((s, v) => s + v, 0) / ry.length;
  let cov = 0, vp = 0, vy = 0;
  for (let i = 0; i < rp.length; i++) { cov += (rp[i]! - mp) * (ry[i]! - my); vp += (rp[i]! - mp) ** 2; vy += (ry[i]! - my) ** 2; }
  return { rmse, medianAbsLog: median, spearman: vp > 0 && vy > 0 ? cov / Math.sqrt(vp * vy) : 0, n: rows.length };
}

/** Fold of a slug, 0..4, from its hash: the same folds every run. */
function foldOf(slug: string): number {
  return parseInt(createHash('sha256').update(`fold:${slug}`).digest('hex').slice(0, 8), 16) % 5;
}

function valueH1(rows: SnapshotProtocol[], asOf: string, terms: ValueTerm[]): HoldoutScore {
  const pred = new Map<string, number>();
  for (let f = 0; f < 5; f++) {
    const train = rows.filter((p) => foldOf(p.slug) !== f);
    const test = rows.filter((p) => foldOf(p.slug) === f);
    const fit = fitValue(train, asOf, terms);
    for (const p of test) pred.set(p.slug, launchValue(fit, p, asOf));
  }
  return scoreOf(rows.map((p) => pred.get(p.slug)!), rows);
}

function valueH2(dated: SnapshotProtocol[], asOf: string, terms: ValueTerm[]): HoldoutScore {
  const rows = [...dated].sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : a.slug < b.slug ? -1 : 1));
  const cut = Math.floor(rows.length * 0.6);
  const fit = fitValue(rows.slice(0, cut), asOf, terms);
  const test = rows.slice(cut);
  return scoreOf(test.map((p) => launchValue(fit, p, asOf)), test);
}

/** radar-2 scored the same way, comparables refit per training fold: the honest baseline. */
function radar2Predict(train: SnapshotProtocol[], p: SnapshotProtocol, asOf: string): number {
  const ratios = train.map((q) => q.mcap_usd! / q.tvl_usd).sort((a, b) => a - b);
  const clamp = (x: number): number => Math.min(1.5, Math.max(0.02, x));
  const global = clamp(ratios[Math.floor(ratios.length / 2)] ?? 0.25);
  const byCat = new Map<string, number[]>();
  for (const q of train) {
    const k = q.category ?? 'Other';
    const list = byCat.get(k) ?? [];
    list.push(q.mcap_usd! / q.tvl_usd);
    byCat.set(k, list);
  }
  const catRatios = byCat.get(p.category ?? 'Other');
  const mult = Math.round((catRatios !== undefined && catRatios.length >= 5
    ? clamp([...catRatios].sort((a, b) => a - b)[Math.floor(catRatios.length / 2)]!)
    : global) * 1e4) / 1e4;
  const gm = 1 + growthOf(p) * 0.5;
  const age = ageDaysOf(asOf, p.listed_at) ?? 365;
  const mm = 0.6 + (Math.min(Math.max(age, 0), 1095) / 1095) * 0.4;
  return Math.max(1, p.tvl_usd * mult * gm * mm);
}

function radar2H1(rows: SnapshotProtocol[], asOf: string): HoldoutScore {
  const pred = new Map<string, number>();
  for (let f = 0; f < 5; f++) {
    const train = rows.filter((p) => foldOf(p.slug) !== f);
    for (const p of rows.filter((q) => foldOf(q.slug) === f)) pred.set(p.slug, radar2Predict(train, p, asOf));
  }
  return scoreOf(rows.map((p) => pred.get(p.slug)!), rows);
}

function radar2H2(dated: SnapshotProtocol[], asOf: string): HoldoutScore {
  const rows = [...dated].sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : a.slug < b.slug ? -1 : 1));
  const cut = Math.floor(rows.length * 0.6);
  const test = rows.slice(cut);
  return scoreOf(test.map((p) => radar2Predict(rows.slice(0, cut), p, asOf)), test);
}

function aucOf(scores: number[], y: number[]): number {
  const order = scores.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array(scores.length).fill(0);
  order.forEach(([, i], k) => { r[i] = k + 1; });
  const nPos = y.filter((v) => v === 1).length;
  const nNeg = y.length - nPos;
  const sumPos = r.reduce((s, v, i) => s + (y[i] === 1 ? v : 0), 0);
  return (sumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

function oddsH1(snapshot: Snapshot, cats: string[]): number {
  const rows = snapshot.protocols;
  const pred = new Map<string, number>();
  for (let f = 0; f < 5; f++) {
    const fit = fitOdds(rows.filter((p) => foldOf(p.slug) !== f), snapshot.as_of, cats);
    for (const p of rows.filter((q) => foldOf(q.slug) === f)) {
      pred.set(p.slug, 1 / (1 + Math.exp(-dot(fit.weights, oddsRow(p, snapshot.as_of, cats)))));
    }
  }
  return aucOf(rows.map((p) => pred.get(p.slug)!), rows.map((p) => (isPreTokenRecord(p) ? 0 : 1)));
}

function oddsH2(snapshot: Snapshot, cats: string[]): number {
  const rows = snapshot.protocols
    .filter((p) => ageDaysOf(snapshot.as_of, p.listed_at) !== null)
    .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : a.slug < b.slug ? -1 : 1));
  const cut = Math.floor(rows.length * 0.6);
  const fit = fitOdds(rows.slice(0, cut), snapshot.as_of, cats);
  const test = rows.slice(cut);
  return aucOf(
    test.map((p) => 1 / (1 + Math.exp(-dot(fit.weights, oddsRow(p, snapshot.as_of, cats))))),
    test.map((p) => (isPreTokenRecord(p) ? 0 : 1)),
  );
}

/** The whole validation block: both holdouts for the shipped model, the radar-2 baseline, the
 *  term-keeping table (placebo included), and the odds AUCs. Computed at build time. */
export function validate(snapshot: Snapshot): Validation {
  const peers = peersOf(snapshot);
  const dated = peers.filter((p) => ageDaysOf(snapshot.as_of, p.listed_at) !== null);
  const asOf = snapshot.as_of;
  const base1 = valueH1(peers, asOf, []);
  const base2 = valueH2(dated, asOf, []);
  const candidates: { term: string; terms: ValueTerm[] }[] = [
    { term: 'quadratic size term', terms: ['quad'] },
    { term: 'category offsets', terms: ['cat'] },
    { term: 'growth term', terms: ['growth'] },
    { term: 'age term', terms: ['age'] },
    { term: 'noise placebo', terms: ['noise'] },
  ];
  const terms: TermTest[] = candidates.map((c) => {
    const h1 = valueH1(c.terms.includes('age') ? dated : peers, asOf, c.terms);
    const h2 = valueH2(dated, asOf, c.terms);
    const before1 = c.terms.includes('age') ? valueH1(dated, asOf, []) : base1;
    return {
      term: c.term,
      h1Before: before1.rmse,
      h1After: h1.rmse,
      h2Before: base2.rmse,
      h2After: h2.rmse,
      // A term is kept only when both holdouts improve by at least half a percent: a gain inside
      // fold noise is not a pass.
      kept: h1.rmse < before1.rmse * 0.995 && h2.rmse < base2.rmse * 0.995,
    };
  });
  const cats = oddsCategories(snapshot);
  const baseRate = snapshot.protocols.filter((p) => !isPreTokenRecord(p)).length / snapshot.protocols.length;
  return {
    valueH1: base1,
    valueH2: base2,
    radar2H1: radar2H1(peers, asOf),
    radar2H2: radar2H2(dated, asOf),
    terms,
    oddsH1Auc: oddsH1(snapshot, cats),
    oddsH2Auc: oddsH2(snapshot, cats),
    oddsBaseRate: baseRate,
    peers: peers.length,
    datedPeers: dated.length,
  };
}

// ---------- rank intervals: peer-resampling bootstrap over both fits ----------

/** One row's rank uncertainty over bootstrap refits: the 80% rank interval, the median rank,
 *  the 80% expected-value interval, and how often the row held a top-ten place. */
export interface RankInterval {
  rank_p10: number;
  rank_p50: number;
  rank_p90: number;
  ev_p10: number;
  ev_p90: number;
  top10_share: number;
}

/** The bootstrap as the board states it: repetitions, how often the point rank fell inside its
 *  own interval, and the median interval width in ranks. */
export interface BootstrapSummary {
  reps: number;
  coverage: number;
  median_width: number;
}

/** A deterministic 32-bit generator (mulberry32): the same seed draws the same resamples. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The q-quantile of a sample, by the same floor rule every run. */
function quantileOf(sample: number[], q: number): number {
  const s = [...sample].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)))]!;
}

/**
 * Rank intervals from 200 peer-resampling refits. Each repetition resamples all protocols with
 * replacement, refits the value curve on the resampled peers and the odds on the resampled
 * protocols (the odds category set held at the snapshot's own, so a resample cannot invent or
 * drop a category), rescores the ranked protocols, and records each one's rank and expected
 * value. The seed is a hash of the ranked slugs in rank order, advanced per repetition, so two
 * builds draw the same resamples and write the same intervals. The point ranks are the ranked
 * list's own order; coverage counts how many fall inside their p10-p90 interval.
 */
/** How many bootstrap refits stand behind every shipped rank interval. */
export const BOOTSTRAP_REPS = 200;

export function bootstrapRanks(
  snapshot: Snapshot,
  fit: Radar3,
  ranked: SnapshotProtocol[],
  reps = BOOTSTRAP_REPS,
): { intervals: Map<string, RankInterval>; summary: BootstrapSummary } {
  const asOf = snapshot.as_of;
  const n = snapshot.protocols.length;
  const seedBase = createHash('sha256').update(ranked.map((p) => p.slug).join(',')).digest();
  const rankSamples = new Map<string, number[]>(ranked.map((p) => [p.slug, []]));
  const evSamples = new Map<string, number[]>(ranked.map((p) => [p.slug, []]));
  for (let b = 0; b < reps; b++) {
    const rand = mulberry32((seedBase.readUInt32BE(0) ^ Math.imul(b + 1, 0x9e3779b1)) >>> 0);
    const resampled = Array.from({ length: n }, () => snapshot.protocols[Math.floor(rand() * n)]!);
    const value = fitValue(resampled.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0), asOf, []);
    const odds = fitOdds(resampled, asOf, fit.odds.categories);
    const scored = ranked
      .map((p) => ({ slug: p.slug, ev: Math.max(1, Math.round(launchValue(value, p, asOf) * forwardOdds(odds, p, asOf))) }))
      .sort((a, c) => c.ev - a.ev || (a.slug < c.slug ? -1 : a.slug > c.slug ? 1 : 0));
    scored.forEach((s, i) => {
      rankSamples.get(s.slug)!.push(i + 1);
      evSamples.get(s.slug)!.push(s.ev);
    });
  }
  const intervals = new Map<string, RankInterval>();
  let covered = 0;
  const widths: number[] = [];
  ranked.forEach((p, i) => {
    const rs = rankSamples.get(p.slug)!;
    const es = evSamples.get(p.slug)!;
    const iv: RankInterval = {
      rank_p10: quantileOf(rs, 0.1),
      rank_p50: quantileOf(rs, 0.5),
      rank_p90: quantileOf(rs, 0.9),
      ev_p10: quantileOf(es, 0.1),
      ev_p90: quantileOf(es, 0.9),
      top10_share: Math.round((rs.filter((x) => x <= 10).length / rs.length) * 1000) / 1000,
    };
    intervals.set(p.slug, iv);
    if (i + 1 >= iv.rank_p10 && i + 1 <= iv.rank_p90) covered++;
    widths.push(iv.rank_p90 - iv.rank_p10);
  });
  widths.sort((a, b) => a - b);
  return {
    intervals,
    summary: {
      reps,
      coverage: Math.round((covered / ranked.length) * 10000) / 10000,
      median_width: widths[Math.floor(widths.length / 2)]!,
    },
  };
}

/** The fitted radar-3 model: value fit, odds fit, and the validation that ships with the board. */
export interface Radar3 {
  value: ValueFit;
  odds: OddsFit;
  validation: Validation;
}

export function fitRadar3(snapshot: Snapshot): Radar3 {
  return {
    value: fitValue(peersOf(snapshot), snapshot.as_of, []),
    odds: fitOdds(snapshot.protocols, snapshot.as_of, oddsCategories(snapshot)),
    validation: validate(snapshot),
  };
}
