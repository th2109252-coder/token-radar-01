// Token Radar's farm engine, radar-3: a costed verdict for every ranked protocol.
//
// The board's implied value says what a launch might be worth in expectation; this engine says
// whether farming it pays. Every verdict is arithmetic on the row's own numbers under assumptions
// stated here and on the page, so a reader can recompute any row:
//
//   expected gross  = implied value x pool share x sqrt(capital / 100) / farmers x haircut
//   costs           = gas (chain-priced transactions) + capital x 12%/yr x hold / 365
//   net             = gross - costs;  net hourly = net / hours
//   break-even pool share = costs x farmers / (implied value x weight x haircut)
//   break-even farmers    = implied value x pool share x weight x haircut / costs
//
// Assumptions (also shipped in the data and printed on the page):
//   - a future token gives 5% of its launch value to farmers (the pool share);
//   - farmers number 180 x (TVL / $1M)^0.55, clamped to 200..30,000: attention grows with size,
//     sublinearly, so a small protocol is diluted less than a giant;
//   - points weight grows with the square root of capital, the average farmer at $100, so a
//     $1,000 position earns about 3.2x a $100 one, not 10x;
//   - only 60% of expected gross is counted (the haircut): the value model's median holdout
//     error is 2.9x to 3.8x, and the haircut is the margin that error demands;
//   - capital costs 12%/yr: 4% Treasury bills plus 8% for protocol and contract risk;
//   - one transaction costs $9 on Ethereum, $4 on Bitcoin, $0.50 on other chains;
//   - time is 0.4h to set up, 0.15h a week, 0.3h to claim.
//
// Verdicts: farm when net is positive, net hourly clears $20 and gross is at least 1.8x costs;
// thin when net is positive below that bar; skip when no capital tier nets positive. The
// recommended tier is the smallest tier that farms, else the smallest that nets positive.

import type { SnapshotProtocol } from './model.ts';

/** The farm engine's stated assumptions, shipped in the data so the page prints the same numbers. */
export const FARM_ASSUMPTIONS = {
  pool_share: 0.05,
  farmers_base: 180,
  farmers_exponent: 0.55,
  farmers_min: 200,
  farmers_max: 30_000,
  haircut: 0.6,
  capital_rate: 0.12,
  tbill_rate: 0.04,
  gas_eth_usd: 9,
  gas_btc_usd: 4,
  gas_other_usd: 0.5,
  setup_hours: 0.4,
  weekly_hours: 0.15,
  claim_hours: 0.3,
  farm_hourly_bar: 20,
  farm_margin: 1.8,
  tiers_usd: [50, 250, 1000],
  average_farmer_capital_usd: 100,
} as const;

export type FarmVerdict = 'farm' | 'thin' | 'skip';

/** One capital tier's arithmetic for a protocol. */
export interface FarmTier {
  capital_usd: number;
  weight: number;
  expected_gross_usd: number;
  costs_usd: number;
  net_usd: number;
  net_hourly_usd: number;
  verdict: FarmVerdict;
}

/** A protocol's farm verdict: the recommended tier's numbers, the break-evens, and every tier. */
export interface FarmBlock {
  verdict: FarmVerdict;
  capital_usd: number;
  farmers_est: number;
  pool_share: number;
  weight: number;
  expected_gross_usd: number;
  gas_usd: number;
  opportunity_cost_usd: number;
  costs_usd: number;
  time_hours: number;
  net_usd: number;
  net_hourly_usd: number;
  break_even_pool_share: number;
  break_even_farmers: number;
  hold_days: number;
  tiers: FarmTier[];
}

const A = FARM_ASSUMPTIONS;
const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Expected farmer count from TVL: attention grows sublinearly with size. */
export function farmersFor(tvlUsd: number): number {
  const n = Math.round(A.farmers_base * Math.pow(Math.max(tvlUsd, 1) / 1e6, A.farmers_exponent));
  return Math.min(A.farmers_max, Math.max(A.farmers_min, n));
}

/** One transaction's gas on a chain, in dollars. */
export function gasPerTx(chain: string): number {
  if (chain === 'Ethereum') return A.gas_eth_usd;
  if (chain === 'Bitcoin') return A.gas_btc_usd;
  return A.gas_other_usd;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
export function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The first chain a protocol names, or a neutral phrase. */
export function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** One tier's verdict from its numbers: the farm bar is hourly pay and a margin over costs. */
function tierVerdict(gross: number, costs: number, net: number, hourly: number): FarmVerdict {
  if (net <= 0) return 'skip';
  return hourly >= A.farm_hourly_bar && gross >= A.farm_margin * costs ? 'farm' : 'thin';
}

/** The farm verdict for one protocol, from its implied value, TVL, chain and age alone. */
export function farmVerdict(impliedUsd: number, tvlUsd: number, chain: string, ageDays: number | null): FarmBlock {
  const farmers = farmersFor(tvlUsd);
  const hold = holdDaysFor(ageDays);
  const weeks = Math.floor(hold / 7);
  const txs = 2 + weeks + 1;
  const gas = txs * gasPerTx(chain);
  const hours = A.setup_hours + A.weekly_hours * weeks + A.claim_hours;
  const tiers: FarmTier[] = A.tiers_usd.map((capital) => {
    const weight = Math.sqrt(capital / A.average_farmer_capital_usd);
    const gross = (impliedUsd * A.pool_share * weight * A.haircut) / farmers;
    const opp = (capital * A.capital_rate * hold) / 365;
    const costs = gas + opp;
    const net = gross - costs;
    const hourly = net / hours;
    return {
      capital_usd: capital,
      weight: round4(weight),
      expected_gross_usd: round2(gross),
      costs_usd: round2(costs),
      net_usd: round2(net),
      net_hourly_usd: round2(hourly),
      verdict: tierVerdict(gross, costs, net, hourly),
    };
  });
  const rec = tiers.find((t) => t.verdict === 'farm') ?? tiers.find((t) => t.verdict === 'thin') ?? tiers[0]!;
  const weight = Math.sqrt(rec.capital_usd / A.average_farmer_capital_usd);
  const opp = (rec.capital_usd * A.capital_rate * hold) / 365;
  const denom = impliedUsd * weight * A.haircut;
  return {
    verdict: rec.verdict,
    capital_usd: rec.capital_usd,
    farmers_est: farmers,
    pool_share: A.pool_share,
    weight: round4(weight),
    expected_gross_usd: rec.expected_gross_usd,
    gas_usd: round2(gas),
    opportunity_cost_usd: round2(opp),
    costs_usd: rec.costs_usd,
    time_hours: round2(hours),
    net_usd: rec.net_usd,
    net_hourly_usd: rec.net_hourly_usd,
    break_even_pool_share: denom > 0 ? Math.round(((rec.costs_usd * farmers) / denom) * 1e6) / 1e6 : 1,
    break_even_farmers: rec.costs_usd > 0 ? Math.round((impliedUsd * A.pool_share * weight * A.haircut) / rec.costs_usd) : farmers,
    hold_days: hold,
    tiers,
  };
}

// ---------- the dated plan ----------

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

const DAY_MS = 86_400_000;

/** The ISO date `days` after `asOf` (YYYY-MM-DD), in UTC. */
function datePlus(asOf: string, days: number): string {
  const t = Date.parse(`${asOf}T00:00:00Z`) + days * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

const money = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;
const money2 = (n: number): string => `$${n.toFixed(2)}`;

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
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'Adjust the position: add or remove a little collateral, or borrow and repay a small amount.';
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return 'Swap a small amount through the pool or add a little liquidity.';
  if (c.includes('bridge')) return 'Bridge a small amount and use it on the destination chain.';
  if (c.includes('staking') || c.includes('restak')) return 'Check the staking rewards and restake what has accrued.';
  if (c.includes('perpetual') || c.includes('derivative')) return 'Open and close one small position.';
  if (c.includes('prediction')) return 'Place one small market position.';
  if (c.includes('curator') || c.includes('allocator')) return 'Vote on a vault proposal or rebalance a small amount.';
  if (c.includes('rwa')) return 'Check the yield accrual and keep the position.';
  if (c.includes('insurance')) return 'Review the cover and renew it before it lapses.';
  if (c.includes('chain')) return "Use the chain's flagship app, such as a swap or a deposit.";
  return 'Make one qualifying action, such as a deposit, a borrow, a swap or a vote.';
}

/** The momentum note from 7-day TVL growth: timing advice, never a change to the verdict math. */
function momentumNote(p: SnapshotProtocol): string {
  const g = p.change_7d;
  if (g !== null && g >= 10) return ` TVL is up ${g.toFixed(1)}% in 7 days: start this week, before the crowd dilutes the pool.`;
  if (g !== null && g <= -10) return ` TVL is down ${Math.abs(g).toFixed(1)}% in 7 days: halve the tier or wait a week for the fall to settle.`;
  return '';
}

/**
 * A protocol's dated farm plan. Farm and thin get 9 to 11 dated steps (verdict, wallet, the main
 * action, weekly actions, a hold-end check, the claim window, the log); skip gets a watch plan
 * that commits no capital and names the triggers that would change the verdict. Every step
 * carries the row's own numbers, so the verdict recomputes from the plan itself.
 */
export function farmPlan(p: SnapshotProtocol, ageDays: number | null, impliedUsd: number, odds1y: number, asOf: string): { farm: FarmBlock; steps: string[] } {
  const chain = chainOf(p);
  const farm = farmVerdict(impliedUsd, p.tvl_usd, chain, ageDays);
  const txGas = gasPerTx(chain);
  const gasWord = chain === 'Ethereum' ? `$${txGas} of gas per transaction` : chain === 'Bitcoin' ? `$${txGas} of fees per transaction` : 'under $1 of gas per transaction';
  const bePct = (farm.break_even_pool_share * 100).toFixed(2);
  const steps: FarmStep[] = [];

  if (farm.verdict === 'skip') {
    const best = farm.tiers.reduce((a, t) => (t.net_usd > a.net_usd ? t : a));
    steps.push({
      text: `${datePlus(asOf, 0)} (day 0): verdict skip. Implied value ${money(impliedUsd)} at ${(odds1y * 100).toFixed(1)}% launch odds, about ${farm.farmers_est.toLocaleString('en-US')} expected farmers; even the best tier ($${best.capital_usd}) nets ${money2(best.net_usd)} after ${money2(best.costs_usd)} of costs. Commit no capital.`,
      cost: 'nothing',
      time: '5 minutes to read',
    });
    steps.push({
      text: `The math: it pays only if farmers receive at least ${bePct}% of launch value (the board assumes 5%) or farmers stay under ${farm.break_even_farmers.toLocaleString('en-US')}. On ${chain} each transaction costs ${gasWord}, and that is what sinks it.`,
      cost: 'nothing',
      time: '5 minutes',
    });
    steps.push({
      text: `${datePlus(asOf, 7)} (day 7): check whether ${p.name} has announced a points program or a token timeline; either one raises the odds the model cannot see yet.`,
      cost: 'nothing',
      time: '10 minutes',
    });
    steps.push({
      text: `${datePlus(asOf, 14)} (day 14): recheck TVL. If TVL has grown 25% or more since ${asOf}, the implied value and the verdict both move; rerun the numbers before committing.`,
      cost: 'nothing',
      time: '10 minutes',
    });
    steps.push({
      text: `${datePlus(asOf, 30)} (day 30): revisit. Farm only if the recomputed net turns positive at some tier, or gas on ${chain} has fallen enough that costs drop below the expected gross.`,
      cost: 'nothing until the numbers turn',
      time: '15 minutes',
    });
    steps.push({
      text: `Keep the wallet unfunded meanwhile and log the checks; a skip that is watched costs nothing and catches the turn early.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    });
    return { farm, steps: steps.map(stepText) };
  }

  const cap = farm.capital_usd;
  const weeks = Math.floor(farm.hold_days / 7);
  const verdictWord = farm.verdict === 'farm' ? 'farm' : 'thin: positive but marginal, use spare capital and time only';
  steps.push({
    text: `${datePlus(asOf, 0)} (day 0): verdict ${verdictWord}. Implied value ${money(impliedUsd)} at ${(odds1y * 100).toFixed(1)}% launch odds; a 5% farmer pool over about ${farm.farmers_est.toLocaleString('en-US')} farmers at the $${cap} tier expects ${money2(farm.expected_gross_usd)} gross, ${money2(farm.costs_usd)} of costs, ${money2(farm.net_usd)} net over ${farm.time_hours} hours (${money2(farm.net_hourly_usd)}/hour).${momentumNote(p)}`,
    cost: 'nothing yet',
    time: '10 minutes to read',
  });
  steps.push({
    text: `${datePlus(asOf, 0)} (day 0): use a fresh wallet that holds only the farm funds, keep its seed phrase offline, and fund it with $${cap} plus a gas budget of ${money2(farm.gas_usd)} for ${2 + weeks + 1} transactions on ${chain}.`,
    cost: `${gasWord} for the funding transaction`,
    time: '10 minutes',
  });
  steps.push({
    text: `${datePlus(asOf, 1)} (day 1): ${actionFor(p, cap, chain)} Screenshot the position and the transaction hash for the log.`,
    cost: `$${cap} of capital and ${gasWord}`,
    time: '15 minutes to set up',
  });
  const weeklyStep = (week: number): FarmStep => ({
    text: `${datePlus(asOf, week * 7)} (day ${week * 7}): ${weeklyFor(p)} Check the protocol's points or rewards page still counts the position.`,
    cost: gasWord,
    time: '10 minutes',
  });
  // Weeks 1-4 get their own dated step; later weeks share one step that repeats the same action,
  // so the plan stays within the gate's twelve steps however long the hold runs.
  const laterWeeks: FarmStep = {
    text: `${datePlus(asOf, 35)} to ${datePlus(asOf, weeks * 7)} (days 35-${weeks * 7}): repeat the weekly action every 7 days (${weeklyFor(p).charAt(0).toLowerCase()}${weeklyFor(p).slice(1)}) and check the points page each time; skip no week, snapshots reward consistency.`,
    cost: `${gasWord} each week`,
    time: '10 minutes a week',
  };
  if (farm.verdict === 'farm') {
    for (let w = 1; w <= Math.min(weeks, 4); w++) steps.push(weeklyStep(w));
    if (weeks > 4) steps.push(laterWeeks);
  } else {
    for (let w = 1; w <= Math.min(weeks, 4); w += 2) steps.push(weeklyStep(w));
    if (weeks > 4) steps.push(laterWeeks);
  }
  steps.push({
    text: `${datePlus(asOf, farm.hold_days)} (day ${farm.hold_days}): hold-end check. The position has been counted across ${weeks} weekly snapshots; top it back up to $${cap} if fees or price moves shrank it, and confirm the points balance.`,
    cost: `the $${cap} stays in the position; ${gasWord} if you top up`,
    time: '10 minutes',
  });
  steps.push({
    text: `Claim window (when the token launches, odds ${(odds1y * 100).toFixed(1)}% within a year): claim only from the link the protocol itself publishes, never pay to claim, and move the claim to a cold wallet the same day.`,
    cost: `${gasWord} for the claim`,
    time: '15 minutes',
  });
  steps.push({
    text: `Exit rule: the plan breaks even if farmers receive at least ${bePct}% of launch value or stay under ${farm.break_even_farmers.toLocaleString('en-US')} farmers. If a points leaderboard shows far more farmers than that, withdraw early and keep the capital.`,
    cost: `${gasWord} to withdraw`,
    time: '10 minutes',
  });
  steps.push({
    text: `Write the wallet, the dates, every transaction and the points balance in a farm log, so the position can be repeated, audited or unwound without guessing.`,
    cost: 'nothing but the log',
    time: '5 minutes',
  });
  return { farm, steps: steps.map(stepText) };
}
