import { takaro, data, TakaroUserError } from '@takaro/helpers';

// One round at a time per game server. The whole round (players, bets, who is still standing) lives in
// one variable, and every change to it happens while holding LOCK_KEY, so two commands or two cron runs
// can never both read the same round and overwrite each other.
export const STATE_KEY = 'royale_state';
export const LOCK_KEY = 'royale_lock';
// One per player per round: created right before that player is paid (prize, bet win or refund).
// Takaro's unique (key, server, player, module) index makes a second payment to the same player impossible.
export const payKey = (roundId) => `royale_pay:${roundId}`;

export const PLAY_PERMISSION = 'ROYALE_PLAY';
export const HOST_PERMISSION = 'ROYALE_HOST';
export const MANAGE_PERMISSION = 'ROYALE_MANAGE';

const LOCK_MS = 60 * 1000;
const LOCK_TRIES = 6;
// Full payout passes with open payments before the round is closed and the rest is left to an admin.
const MAX_PAY_ATTEMPTS = 15;
// One run stops paying after this long and saves, so it always finishes well inside the 60 s lock.
const PAY_RUN_BUDGET_MS = 30 * 1000;
// Biggest single bet when maxBet is 0 (no limit): keeps every sum and share a safe integer.
export const BET_CAP = 1e9;
// Payouts an admin has to check by hand (unclear or given up) are kept here, without expiry.
export const unpaidKey = (roundId) => `royale_unpaid:${roundId}`;
const MARKER_TTL_MS = 7 * 24 * 3600 * 1000;
const MIN_TICK_GAP_MS = 40 * 1000;
const MAX_STATUS_NAMES = 15;

export const DEFAULT_SOLO_EVENTS = [
  '{player} tripped over a cactus and is out.',
  '{player} followed a treasure map straight off a cliff. Out!',
  '{player} stopped to tie their shoelaces and got left behind. Out.',
  '{player} ate the mystery berries. Bad idea. Out.',
  '{player} tried to pet a very angry goose and fled the arena.',
  '{player} fell asleep on watch duty. Out.',
  '{player} sneezed while hiding and was spotted. Out!',
  '{player} challenged the weather to a duel and lost.',
  '{player} built a fort out of cardboard. Then it rained. Out.',
  '{player} forgot which way was north and walked off the map.',
  '{player} tried to tame a bear with a sandwich. The bear kept the sandwich. Out.',
  '{player} stepped on a rake. Classic. Out.',
  '{player} went back for their favorite hat and never returned.',
  '{player} opened a loot crate full of angry bees. Out.',
];

export const DEFAULT_DUEL_EVENTS = [
  '{winner} outsmarted {loser}. {loser} is out.',
  '{winner} beat {loser} in a staring contest. {loser} is out.',
  '{winner} tricked {loser} into opening a box of bees.',
  '{winner} grabbed the last can of beans before {loser} could. {loser} is out.',
  '{winner} beat {loser} to the safe zone by one step.',
  '{winner} pushed {loser} into a very cold lake.',
  '{winner} beat {loser} at rock paper scissors. {loser} is out.',
  '{loser} trusted {winner}. That was a mistake.',
  '{winner} ambushed {loser} from a bush with a pillow.',
  '{winner} sold {loser} a fake map. {loser} is out.',
  '{winner} out-danced {loser}. {loser} leaves in shame.',
  '{winner} and {loser} fought over a backpack. {winner} kept it, {loser} is out.',
];

export const DEFAULT_REVIVE_EVENTS = [
  '{player} crawled back out of the bushes. They are back in!',
  '{player} found a second wind and rejoins the fight!',
  '{player} bribed the referee and is back in the game.',
  'Plot twist: {player} was only pretending. They are back!',
];

export async function getSetting(key, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, data.gameServerId);
    return res.data.data.value ?? fallback;
  } catch (err) {
    console.log(`text-royale: could not read setting ${key}: ${err}`);
    return fallback;
  }
}

export async function textContext() {
  const [prefix, currency, economy] = await Promise.all([
    getSetting('commandPrefix', '/'),
    getSetting('currencyName', 'coins'),
    getSetting('economyEnabled', 'true'),
  ]);
  return { prefix, currency, economyEnabled: String(economy) === 'true' };
}

/** Config read once, with every number clamped to a safe whole number. */
export function readConfig(raw) {
  const c = raw ?? {};
  const int = (v, def, min, max) => {
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  };
  const list = (v, def) => {
    const items = Array.isArray(v) ? v.map((s) => clean(s)).filter(Boolean) : [];
    return items.length ? items : def;
  };
  return {
    entryFee: int(c.entryFee, 50, 0, 1e9),
    lobbyMinutes: int(c.lobbyMinutes, 3, 1, 60),
    minPlayers: int(c.minPlayers, 3, 2, 1000),
    maxPlayers: int(c.maxPlayers, 50, 0, 1000),
    houseCutPercent: int(c.houseCutPercent, 10, 0, 100),
    winnerBonus: int(c.winnerBonus, 0, 0, 1e9),
    cooldownMinutes: int(c.cooldownMinutes, 10, 0, 1440),
    maxEventsPerTick: int(c.maxEventsPerTick, 3, 1, 5),
    reviveChancePercent: int(c.reviveChancePercent, 5, 0, 100),
    maxRevivesPerRound: int(c.maxRevivesPerRound, 1, 0, 10),
    betsEnabled: c.betsEnabled !== false,
    minBet: int(c.minBet, 10, 1, 1e9),
    maxBet: int(c.maxBet, 1000, 0, 1e9),
    soloEvents: list(c.soloEvents, DEFAULT_SOLO_EVENTS),
    duelEvents: list(c.duelEvents, DEFAULT_DUEL_EVENTS),
    reviveEvents: list(c.reviveEvents, DEFAULT_REVIVE_EVENTS),
  };
}

/** One chat line: no line breaks (7D2D shows them raw), trimmed. */
export function clean(s) {
  return String(s ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function money(n, ctx) {
  return `${Math.floor(Number(n) || 0)} ${ctx.currency}`;
}

export function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function randomInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function chance(percent) {
  return percent > 0 && Math.random() * 100 < percent;
}

/** Never throws: a server that is offline must not stop a payout from being saved. */
export async function broadcast(message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, { message: clean(message) });
  } catch (err) {
    console.log(`text-royale: broadcast failed: ${err}`);
  }
}

export async function pmGameId(gameId, message) {
  if (!gameId) return;
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, { message: clean(message), opts: { recipient: { gameId } } });
  } catch (err) {
    console.log(`text-royale: PM to ${gameId} failed: ${err}`);
  }
}

// ---------- state + lock ----------

export async function loadState(moduleId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [STATE_KEY], gameServerId: [data.gameServerId], moduleId: [moduleId] },
  });
  const row = res.data.data[0] ?? null;
  return { row, state: (row && parseJson(row.value)) || null };
}

export async function saveState(moduleId, row, state) {
  const value = JSON.stringify(state);
  if (row) {
    await takaro.variable.variableControllerUpdate(row.id, { value });
    return row;
  }
  const res = await takaro.variable.variableControllerCreate({ key: STATE_KEY, value, gameServerId: data.gameServerId, moduleId });
  return res.data.data;
}

/**
 * Runs fn({ row, state }) while holding the round lock. The increment is atomic, so only one caller
 * sees 1. Commands retry a few times; the cron (quiet) gives up at once and tries again next minute.
 * Returns null when the lock was busy in quiet mode.
 */
export async function withLock(moduleId, fn, { quiet = false } = {}) {
  let lock = null;
  for (let i = 0; i < (quiet ? 1 : LOCK_TRIES) && !lock; i++) {
    const res = await takaro.variable.variableControllerIncrement({
      key: LOCK_KEY,
      amount: 1,
      expiresAt: new Date(Date.now() + LOCK_MS).toISOString(),
      gameServerId: data.gameServerId,
      moduleId,
    });
    if (Number(res.data.data.value) === 1) lock = res.data.data;
  }
  if (!lock) {
    if (quiet) return null;
    throw new TakaroUserError('Text Royale is busy right now. Try again in a moment.');
  }
  try {
    return await fn(await loadState(moduleId));
  } finally {
    try {
      await takaro.variable.variableControllerDelete(lock.id);
    } catch (err) {
      console.log(`text-royale: could not release the lock (it expires by itself): ${err}`);
    }
  }
}

export function isActive(state) {
  return Boolean(state && ['lobby', 'running', 'settling', 'cancelling'].includes(state.status));
}

// ---------- money ----------

export async function balanceOf(playerId) {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(data.gameServerId, playerId);
  return Number(res.data.data.currency) || 0;
}

/**
 * Takes amount from a player or throws a TakaroUserError. A deduct call that errors but did take the
 * money (timeout) counts as taken, so the caller goes on and the player is not left out of pocket.
 */
export async function takeMoney(playerId, amount, notEnough) {
  let before = null;
  try {
    before = await balanceOf(playerId);
  } catch (err) {
    console.log(`text-royale: could not read balance of ${playerId}: ${err}`);
  }
  if (before !== null && before < amount) throw new TakaroUserError(notEnough);
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerDeductCurrency(data.gameServerId, playerId, { currency: amount });
    return;
  } catch (err) {
    console.log(`text-royale: deduct of ${amount} from ${playerId} failed: ${err}`);
  }
  let after = null;
  try {
    after = await balanceOf(playerId);
  } catch {
    // handled below
  }
  if (before !== null && after !== null) {
    if (after <= before - amount) return;
    throw new TakaroUserError(notEnough);
  }
  console.error(`text-royale: deduct of ${amount} from ${playerId} is unclear, check by hand.`);
  throw new TakaroUserError('Something went wrong taking the payment. If money is missing, ask an admin.');
}

/** Gives money back right away, used when a join failed after the fee was taken. */
export async function refundNow(playerId, amount) {
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(data.gameServerId, playerId, { currency: amount });
  } catch (err) {
    console.error(`text-royale: REFUND of ${amount} to ${playerId} failed, pay by hand: ${err}`);
  }
}

/**
 * Saves the round after money was taken. When the save errors, the round is read again: if the change
 * did land (a timeout after the write) nothing is refunded, otherwise the money goes back.
 */
export async function saveAfterPayment(moduleId, row, next, landed, playerId, amount, failMsg) {
  try {
    await saveState(moduleId, row, next);
    return;
  } catch (err) {
    console.log(`text-royale: could not save the round: ${err}`);
  }
  let saved;
  try {
    saved = (await loadState(moduleId)).state;
  } catch (err) {
    console.error(`text-royale: save of ${playerId} (${amount}) is unclear, check by hand: ${err}`);
    throw new TakaroUserError('Something went wrong. If money is missing, ask an admin.');
  }
  if (landed(saved)) return;
  if (amount > 0) await refundNow(playerId, amount);
  throw new TakaroUserError(failMsg);
}

async function findPayMarker(moduleId, roundId, playerId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [payKey(roundId)], gameServerId: [data.gameServerId], moduleId: [moduleId], playerId: [playerId] },
  });
  return res.data.data[0] ?? null;
}

/**
 * Pays one player once per round. Returns 'paid', 'failed' (surely not paid, safe to retry) or
 * 'unclear' (maybe paid: never paid again automatically).
 * The marker is created as 'pending' before the money moves and set to 'paid' after. A marker that
 * already exists is never paid again: 'paid' counts as done, 'pending' (another run is paying right
 * now, or a run died half-way) stays unclear. When addCurrency errors the balance is read again: a
 * timeout can still have paid. Only a payment that surely did not happen removes its marker.
 */
export async function payOnce(moduleId, roundId, playerId, amount) {
  if (!(amount > 0)) return 'paid';
  if (!Number.isSafeInteger(amount)) {
    console.error(`text-royale: refusing to pay ${amount} to ${playerId} (not a safe whole number)`);
    return 'unclear';
  }
  let marker;
  try {
    const res = await takaro.variable.variableControllerCreate({
      key: payKey(roundId),
      value: 'pending',
      gameServerId: data.gameServerId,
      moduleId,
      playerId,
      // A round is paid within minutes; the marker only has to outlive that, then it cleans itself up.
      expiresAt: new Date(Date.now() + MARKER_TTL_MS).toISOString(),
    });
    marker = res.data.data;
  } catch {
    try {
      const found = await findPayMarker(moduleId, roundId, playerId);
      if (!found) return 'failed';
      return found.value === 'paid' ? 'paid' : 'unclear';
    } catch {
      return 'unclear';
    }
  }
  let before = null;
  try {
    before = await balanceOf(playerId);
  } catch {
    // only used to check a failed payment
  }
  let paid;
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(data.gameServerId, playerId, { currency: amount });
    paid = true;
  } catch (err) {
    console.log(`text-royale: paying ${amount} to ${playerId} failed: ${err}`);
    let after = null;
    try {
      if (before !== null) after = await balanceOf(playerId);
    } catch {
      // stays unclear
    }
    if (after === null) return 'unclear';
    paid = after >= before + amount;
  }
  if (paid) {
    await takaro.variable.variableControllerUpdate(marker.id, { value: 'paid' }).catch((err) => console.log(`text-royale: could not mark ${playerId} paid: ${err}`));
    return 'paid';
  }
  try {
    await takaro.variable.variableControllerDelete(marker.id);
    return 'failed';
  } catch {
    return 'unclear';
  }
}

/** floor(amount * (100 - cut) / 100): the house cut is always rounded up, so rounding never creates money. */
export function afterCut(amount, cutPercent) {
  return Math.floor((amount * (100 - cutPercent)) / 100);
}

/**
 * Parimutuel: every bet on the winner gets its share of the pool after the house cut, rounded down.
 * Nobody bet on the winner: every bet is refunded in full. Returns [{ playerId, name, gameId, amount, kind }].
 */
export function betPayouts(bets, winnerId, cutPercent) {
  const pool = bets.reduce((s, b) => s + b.amount, 0);
  const winning = bets.filter((b) => b.target === winnerId);
  const winningStake = winning.reduce((s, b) => s + b.amount, 0);
  if (pool <= 0) return [];
  if (winningStake <= 0) return bets.map((b) => ({ ...who(b), amount: b.amount, kind: 'betRefund' }));
  const net = afterCut(pool, cutPercent);
  // BigInt: net * stake can pass 2^53 with big pools, and a rounded product could pay out too much.
  return winning.map((b) => ({ ...who(b), amount: Number((BigInt(net) * BigInt(b.amount)) / BigInt(winningStake)), kind: 'betWin', stake: b.amount }));
}

function who(p) {
  return { playerId: p.playerId, name: p.name, gameId: p.gameId };
}

// ---------- round flow ----------

export function newRound(cfg, host, nowMs) {
  return {
    id: `${nowMs.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
    status: 'lobby',
    openedAt: new Date(nowMs).toISOString(),
    closesAt: new Date(nowMs + cfg.lobbyMinutes * 60000).toISOString(),
    fee: cfg.entryFee,
    houseCutPercent: cfg.houseCutPercent,
    winnerBonus: cfg.winnerBonus,
    hostName: host.name,
    players: [],
    alive: [],
    out: [],
    bets: [],
    revives: 0,
  };
}

export function pot(state) {
  return state.fee * state.players.length;
}

export function nameOf(state, playerId) {
  return state.players.find((p) => p.playerId === playerId)?.name ?? '?';
}

export function nameList(names) {
  if (names.length <= MAX_STATUS_NAMES) return names.join(', ');
  return `${names.slice(0, MAX_STATUS_NAMES).join(', ')} and ${names.length - MAX_STATUS_NAMES} more`;
}

export function minutesLeft(state, nowMs) {
  return Math.max(0, Math.ceil((Date.parse(state.closesAt) - nowMs) / 60000));
}

/**
 * Starts cancelling: every fee and every bet goes back. The payments are fixed in the state first,
 * so a retry pays exactly the same list. Call inside the lock.
 */
export async function beginCancel(moduleId, row, state, reason) {
  const payments = [
    ...state.players.map((p) => ({ ...who(p), amount: state.fee, kind: 'feeRefund' })),
    ...state.bets.map((b) => ({ ...who(b), amount: b.amount, kind: 'betRefund' })),
  ].filter((p) => p.amount > 0);
  const next = { ...state, status: 'cancelling', cancelReason: reason, payments, payAttempts: 0 };
  return { row: await saveState(moduleId, row, next), state: next };
}

/** The lobby closes: too few players cancels, otherwise the fight starts. Call inside the lock. */
export async function closeLobby(moduleId, row, state, cfg, ctx) {
  if (state.players.length < cfg.minPlayers) {
    const res = await beginCancel(moduleId, row, state, 'players');
    await broadcast(`Text Royale cancelled: only ${state.players.length} player${state.players.length === 1 ? '' : 's'} joined (need ${cfg.minPlayers}). Everybody gets their money back.`);
    return finishPayments(moduleId, res.row, res.state, ctx);
  }
  const next = {
    ...state,
    status: 'running',
    startedAt: new Date().toISOString(),
    alive: state.players.map((p) => p.playerId),
    out: [],
    lastTickAt: new Date().toISOString(),
  };
  const saved = await saveState(moduleId, row, next);
  const prize = afterCut(pot(next), next.houseCutPercent) + next.winnerBonus;
  await broadcast(`Text Royale begins! ${next.players.length} fighters enter the arena.${prize > 0 ? ` The last one standing wins ${money(prize, ctx)}.` : ''}`);
  return { row: saved, state: next };
}

/** One cron tick of fighting: 1 to maxEventsPerTick lines. Returns { lines, alive, out, revives }. */
export function playTick(state, cfg) {
  const alive = [...state.alive];
  const out = [...state.out];
  let revives = state.revives || 0;
  const lines = [];
  const count = randomInt(1, cfg.maxEventsPerTick);
  for (let i = 0; i < count && alive.length > 1; i++) {
    if (out.length && revives < cfg.maxRevivesPerRound && chance(cfg.reviveChancePercent)) {
      const back = out.splice(Math.floor(Math.random() * out.length), 1)[0];
      alive.push(back);
      revives++;
      lines.push(fill(pick(cfg.reviveEvents), { player: nameOf(state, back) }));
      continue;
    }
    if (alive.length >= 2 && Math.random() < 0.5) {
      const wi = Math.floor(Math.random() * alive.length);
      let li = Math.floor(Math.random() * (alive.length - 1));
      if (li >= wi) li++;
      const winner = alive[wi];
      const loser = alive[li];
      alive.splice(li, 1);
      out.push(loser);
      lines.push(fill(pick(cfg.duelEvents), { winner: nameOf(state, winner), loser: nameOf(state, loser), player: nameOf(state, loser) }));
    } else {
      const loser = alive.splice(Math.floor(Math.random() * alive.length), 1)[0];
      out.push(loser);
      lines.push(fill(pick(cfg.soloEvents), { player: nameOf(state, loser), loser: nameOf(state, loser), winner: nameOf(state, loser) }));
    }
  }
  return { lines, alive, out, revives };
}

function fill(template, values) {
  return clean(template.replace(/\{(winner|loser|player)\}/g, (_, k) => values[k] ?? ''));
}

/** Last one standing: fix all payments in the state, then pay them. Call inside the lock. */
export async function beginSettle(moduleId, row, state, ctx) {
  const winnerId = state.alive[0];
  const winner = state.players.find((p) => p.playerId === winnerId);
  const prize = afterCut(pot(state), state.houseCutPercent) + (state.winnerBonus || 0);
  const payments = [];
  if (winner && prize > 0) payments.push({ ...who(winner), amount: prize, kind: 'prize' });
  payments.push(...betPayouts(state.bets, winnerId, state.houseCutPercent).filter((p) => p.amount > 0));
  const next = { ...state, status: 'settling', winnerId, prize, payments, payAttempts: 0 };
  const saved = await saveState(moduleId, row, next);
  await broadcast(`${winner?.name ?? 'Someone'} is the last one standing and wins Text Royale!${prize > 0 ? ` Prize: ${money(prize, ctx)}.` : ''}`);
  return finishPayments(moduleId, saved, next, ctx);
}

/**
 * Pays the open payments of a settling or cancelling round. One run pays for at most PAY_RUN_BUDGET_MS
 * and the cron goes on next minute. Failed and unclear payments are checked again next run (an unclear
 * one is never paid again, only its marker is read). After MAX_PAY_ATTEMPTS full passes the round is
 * closed and what is still open is saved in royale_unpaid:<round> for an admin.
 */
export async function finishPayments(moduleId, row, state, ctx) {
  const startedMs = Date.now();
  let current = { ...state, payments: state.payments.map((p) => ({ ...p })) };
  const unpaid = [];
  let outOfTime = false;
  for (const p of current.payments) {
    if (p.done) continue;
    if (Date.now() - startedMs > PAY_RUN_BUDGET_MS) {
      outOfTime = true;
      break;
    }
    const result = await payOnce(moduleId, current.id, p.playerId, p.amount);
    if (result === 'paid') {
      p.done = true;
      delete p.unclear;
      await tellPaid(p, ctx);
    } else {
      p.unclear = result === 'unclear';
      unpaid.push(p);
    }
  }
  if (outOfTime) {
    row = await saveState(moduleId, row, current);
    return { row, state: current };
  }
  const attempts = (current.payAttempts || 0) + (unpaid.length ? 1 : 0);
  current.payAttempts = attempts;
  if (unpaid.length && attempts < MAX_PAY_ATTEMPTS) {
    row = await saveState(moduleId, row, current);
    return { row, state: current };
  }
  if (unpaid.length) {
    console.error(`text-royale: gave up paying round ${current.id}, check and pay by hand: ${JSON.stringify(unpaid)}`);
    try {
      await takaro.variable.variableControllerCreate({ key: unpaidKey(current.id), value: JSON.stringify(unpaid), gameServerId: data.gameServerId, moduleId });
    } catch (err) {
      console.error(`text-royale: could not save the unpaid list: ${err}`);
    }
  }
  current = { ...current, status: current.status === 'settling' ? 'done' : 'cancelled', finishedAt: new Date().toISOString(), unpaid };
  row = await saveState(moduleId, row, current);
  const wins = current.payments.filter((p) => p.kind === 'betWin' && p.done);
  if (current.status === 'done' && wins.length) {
    await broadcast(`${wins.length} spectator bet${wins.length === 1 ? '' : 's'} on ${nameOf(current, current.winnerId)} paid out.`);
  }
  return { row, state: current };
}

async function tellPaid(p, ctx) {
  if (p.kind === 'betWin') await pmGameId(p.gameId, `Your Text Royale bet won! You get ${money(p.amount, ctx)} (stake ${p.stake}).`);
  else if (p.kind === 'betRefund') await pmGameId(p.gameId, `Your Text Royale bet of ${money(p.amount, ctx)} was refunded.`);
  else if (p.kind === 'feeRefund') await pmGameId(p.gameId, `Your Text Royale entry fee of ${money(p.amount, ctx)} was refunded.`);
}

/**
 * Moves the round one step: closes the lobby when its time is up, plays a fight tick, or retries open
 * payments. Called by the cron every minute and by the admin start command (force = true).
 */
export async function advance(moduleId, row, state, cfg, ctx, { force = false } = {}) {
  if (!state) return { row, state };
  const nowMs = Date.now();
  if (state.status === 'lobby') {
    if (force || nowMs >= Date.parse(state.closesAt)) return closeLobby(moduleId, row, state, cfg, ctx);
    if (!state.reminded && minutesLeft(state, nowMs) <= 1 && cfg.lobbyMinutes >= 2) {
      const next = { ...state, reminded: true };
      row = await saveState(moduleId, row, next);
      await broadcast(`Text Royale starts in 1 minute: ${state.players.length} joined, entry ${money(state.fee, ctx)}. Join with ${ctx.prefix}royalejoin.`);
      return { row, state: next };
    }
    return { row, state };
  }
  if (state.status === 'running') {
    // Two cron runs close together (a retry or overlap) do not play two ticks in the same minute.
    if (!force && state.lastTickAt && nowMs - Date.parse(state.lastTickAt) < MIN_TICK_GAP_MS) return { row, state };
    if (state.alive.length <= 1) return beginSettle(moduleId, row, state, ctx);
    const tick = playTick(state, cfg);
    const next = { ...state, alive: tick.alive, out: tick.out, revives: tick.revives, lastTickAt: new Date(nowMs).toISOString() };
    row = await saveState(moduleId, row, next);
    for (const line of tick.lines) await broadcast(line);
    if (next.alive.length <= 1) return beginSettle(moduleId, row, next, ctx);
    return { row, state: next };
  }
  if (state.status === 'settling' || state.status === 'cancelling') return finishPayments(moduleId, row, state, ctx);
  return { row, state };
}
