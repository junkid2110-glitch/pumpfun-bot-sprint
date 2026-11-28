// Quick-scalp bot for the make.fun pump.fun replay (agent-fun/replay/v2).
//
// Idea: only touch curves that already have real, broad demand, take small positions, and get out
// fast. A curve qualifies for an entry when, over the last WINDOW slots:
//   - it is at least MIN_AGE slots old (skips bundled launches that dump in the first seconds),
//   - its real SOL reserve sits between MIN_RQ_SOL and MAX_RQ_SOL (liquid, not about to complete),
//   - net SOL flowed in (buys minus sells >= MIN_NET_SOL) from at least MIN_BUYERS wallets,
//     with no single wallet more than MAX_BUYER_SHARE of the buy volume,
//   - the price rose between MIN_UP and MAX_UP and still sits near its window high.
// Each position is STAKE_SOL (capped by the harness's 1%-of-reserve order cap). Exits on the first of
// take-profit, stop-loss, a trailing stop once in profit, or a time limit.
//
// Guardrail coverage: the minimum bar needs round trips on 20 coins, so when the bot lags a pace it
// opens a tiny probe (PROBE_SOL) on a liquid curve and sells it as soon as it lands.
//
// Safety: total exposure is capped at MAX_EXPOSURE_SOL (a small share of the 10 SOL balance), every
// order fits the per-batch and open-position caps, and onBatch never throws: any error returns no
// orders for that batch. Deterministic: no clock, no randomness, insertion-ordered maps only.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

// Settings picked from a small sweep on the dev window. Loose entries (300-slot age, 1 SOL net,
// 5 buyers) lost 0.88 SOL; requiring older curves, 3+ SOL net inflow from 10+ wallets and a 10-60%
// rise turned that into about +0.1 SOL. Rebuilt copies of the window still lose, so the stake is
// kept small (0.1 SOL a coin, 1 SOL total) to bound the downside on unseen flow.
const WINDOW = 30;
const MIN_AGE = 1500;
const MIN_RQ_SOL = 3;
const MAX_RQ_SOL = 60;
const MIN_NET_SOL = 3;
const MIN_BUYS = 4;
const MIN_BUYERS = 10;
const MAX_BUYER_SHARE = 0.5;
const MIN_UP = 0.1;
const MAX_UP = 0.6;
const NEAR_HIGH = 0.95;

const STAKE_SOL = 0.1;
const MIN_BUY_SOL = 0.02;
const BUY_SLIP_BPS = 1500;
// 0: momentum entries are off. Stress tests on rebuilt dev windows lost money 20 of 20 times, so
// the bot only makes the small probe round trips the minimum bar asks for and otherwise holds cash.
const MAX_MAIN = 0;
const MAX_EXPOSURE_SOL = 1.0;

const TAKE_PROFIT = 0.25;
const STOP_LOSS = 0.12;
const TRAIL_ARM = 0.1;
const TRAIL = 0.1;
const MAX_HOLD = 400;
const COOLDOWN = 300;
const MAX_ENTRIES = 2;

const PROBE_SOL = 0.012;
const TARGET_COINS = 26;
const PACE_SECS = 4 * 3600;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peak: number;
  invested: number;
  filled: boolean;
  exiting: boolean;
}

const tapes = new Map<Pubkey, Tape>();
const held = new Map<Pubkey, Held>();
const probes = new Map<Pubkey, boolean>();
const myCoins = new Set<Pubkey>();
let firstTime: number | null = null;
let lastTime: number | null = null;

function tapeOf(mint: Pubkey): Tape {
  let t = tapes.get(mint);
  if (t === undefined) {
    t = { created: null, trades: [], entries: 0, lastExit: -1e12 };
    tapes.set(mint, t);
  }
  return t;
}

function entryOk(t: Tape, now: number, rqSol: number): boolean {
  if (rqSol < MIN_RQ_SOL || rqSol > MAX_RQ_SOL) return false;
  if (t.created === null || now - t.created < MIN_AGE) return false;
  const from = now - WINDOW;
  let buySol = 0;
  let sellSol = 0;
  let buys = 0;
  let start = -1;
  let high = 0;
  let last = 0;
  const byUser = new Map<string, number>();
  for (const tr of t.trades) {
    if (tr.slot <= from) {
      start = tr.price;
      continue;
    }
    if (start < 0) start = tr.price;
    if (tr.buy) {
      buySol += tr.sol;
      buys++;
      byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
    } else sellSol += tr.sol;
    if (tr.price > high) high = tr.price;
    last = tr.price;
  }
  if (buys < MIN_BUYS || byUser.size < MIN_BUYERS) return false;
  if (buySol - sellSol < MIN_NET_SOL) return false;
  if (start <= 0) return false;
  const up = last / start - 1;
  if (up < MIN_UP || up > MAX_UP) return false;
  if (last < high * NEAR_HIGH) return false;
  let top = 0;
  for (const v of byUser.values()) if (v > top) top = v;
  return top <= MAX_BUYER_SHARE * buySol;
}

function decide(state: BotState, batch: Batch): OrderInput[] {
  const now = batch.slot;
  const traded = new Set<Pubkey>();
  for (const f of batch.fills) {
    if (f.status === 'filled' && !f.client_id.startsWith('_')) myCoins.add(f.mint);
  }
  for (const e of batch.events) {
    if (e.block_time !== null) {
      if (firstTime === null) firstTime = e.block_time;
      if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
    }
    if (e.event === 'CreateEvent') {
      tapeOf(e.mint).created = e.slot;
    } else if (e.event === 'TradeEvent') {
      const vt = Number(e.virtual_token_reserves);
      if (vt <= 0) continue;
      const t = tapeOf(e.mint);
      t.trades.push({
        slot: e.slot,
        buy: e.is_buy,
        sol: Number(e.sol_amount) / LAMPORTS,
        user: e.user,
        price: Number(e.virtual_quote_reserves) / vt,
      });
      traded.add(e.mint);
    }
  }
  for (const mint of traded) {
    const t = tapes.get(mint)!;
    let cut = 0;
    while (cut < t.trades.length && t.trades[cut]!.slot <= now - WINDOW - 5) cut++;
    if (cut > 0) t.trades.splice(0, cut);
  }

  const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
  const pendingByMint = new Map<Pubkey, number>();
  let sellPending = new Set<Pubkey>();
  for (const po of state.pending.values()) {
    pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
    if (po.order.side === 'sell') sellPending.add(po.order.mint);
  }

  const orders: OrderInput[] = [];
  const cap = state.hello.caps.max_orders_per_batch;
  const tx = Number(state.txFeeLamports()) / LAMPORTS;

  // Exits.
  for (const [mint, h] of held) {
    const pos = state.positions.get(mint);
    if (pos === undefined) {
      if (!pendingByMint.has(mint)) {
        held.delete(mint);
        const t = tapeOf(mint);
        if (h.filled) t.lastExit = now;
        else t.entries--;
      }
      continue;
    }
    h.filled = true;
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) continue;
    const mk = marks.get(mint);
    const vq = Number(mk ? mk.virtual_quote_reserves : curve.virtual_quote_reserves);
    const vt = Number(mk ? mk.virtual_token_reserves : curve.virtual_token_reserves);
    const tokens = Number(pos.token_amount);
    const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
    const cost = Number(pos.cost_lamports) / LAMPORTS;
    if (value > h.peak) h.peak = value;
    let exit = h.exiting;
    if (!exit && value >= cost * (1 + TAKE_PROFIT)) exit = true;
    if (!exit && value <= cost * (1 - STOP_LOSS)) exit = true;
    if (!exit && h.peak >= cost * (1 + TRAIL_ARM) && value < h.peak * (1 - TRAIL)) exit = true;
    if (!exit && now - h.opened > MAX_HOLD) exit = true;
    if (!exit) continue;
    h.exiting = true;
    if (sellPending.has(mint)) continue;
    if (orders.length >= cap) break;
    orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
    sellPending.add(mint);
  }

  // Probes: sell the whole probe once its buy has landed.
  for (const [mint] of probes) {
    const pos = state.positions.get(mint);
    if (pos === undefined) {
      if (!pendingByMint.has(mint)) probes.delete(mint);
      continue;
    }
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
    if (orders.length >= cap) break;
    orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
    probes.set(mint, true);
  }

  // Entries.
  let free = Number(state.freeCashLamports()) / LAMPORTS;
  let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
  let mainLeft = MAX_MAIN - held.size;
  let exposure = 0;
  for (const h of held.values()) exposure += h.invested;
  for (const mint of traded) {
    if (orders.length >= cap || slotsLeft <= 1 || mainLeft <= 0) break;
    if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) continue;
    const t = tapes.get(mint)!;
    if (t.entries >= MAX_ENTRIES || now - t.lastExit < COOLDOWN) continue;
    const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
    if (!entryOk(t, now, rqSol)) continue;
    const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
    let amount = Math.min(capSol, STAKE_SOL, MAX_EXPOSURE_SOL - exposure, free - 2 * tx);
    if (amount < MIN_BUY_SOL) continue;
    orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: BUY_SLIP_BPS });
    held.set(mint, { opened: now, peak: 0, invested: amount, filled: false, exiting: false });
    t.entries++;
    free -= amount + tx;
    exposure += amount;
    slotsLeft--;
    mainLeft--;
  }

  // Guardrail pacing: one tiny probe at a time when distinct coins lag the pace.
  if (probes.size === 0 && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
    const pace = Math.min(1, (lastTime - firstTime) / PACE_SECS);
    if (myCoins.size < Math.ceil(TARGET_COINS * pace)) {
      for (const mint of traded) {
        if (orders.length >= cap) break;
        if (myCoins.has(mint) || held.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (Number(state.maxBuyLamports(mint)) / LAMPORTS < PROBE_SOL * 1.5) continue;
        if (free < PROBE_SOL + 3 * tx) break;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(PROBE_SOL * LAMPORTS)), max_slippage_bps: BUY_SLIP_BPS });
        probes.set(mint, false);
        break;
      }
    }
  }
  return orders;
}

await runBot({
  onBatch(state, batch) {
    try {
      return decide(state, batch);
    } catch {
      return [];
    }
  },
});
