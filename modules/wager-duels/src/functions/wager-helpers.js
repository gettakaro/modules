import { takaro, data, checkPermission, TakaroUserError } from '@takaro/helpers';

// One duel per challenger: key DUEL_KEY, playerId = challenger, value = the duel record (JSON).
export const DUEL_KEY = 'wager_duel';
// Atomic gates (variableControllerIncrement: of several concurrent callers only one sees 1).
const SLOT_KEY = 'wager_slot'; // per player: in a duel (as challenger from the challenge on, as target from accept on)
const INCOMING_KEY = 'wager_incoming'; // per target: one challenge waiting for an answer
const COOLDOWN_KEY = 'wager_cooldown'; // per challenger: time between challenges
const openKey = (id) => `wager_open:${id}`; // closes the pending phase once: accept, decline, cancel or expiry
const settleKey = (id) => `wager_settle:${id}`; // settles the held stakes once: kill, timeout, disconnect or failed accept

export const USE_PERMISSION = 'WAGER_DUELS_USE';
const MIN = 60000;
const DUEL_GATE_TTL_MS = 2 * 24 * 60 * MIN;
const STUCK_GRACE_MS = 10 * MIN;
// A kill reported a little after fightEndsAt (hook queue delay) still counts; the timeout waits this long too.
export const KILL_GRACE_MS = 30000;
// Backstop only: closing a challenge releases the incoming gate. Long enough that a late tick cannot
// let a second challenge in before the first one is closed.
const INCOMING_MARGIN_MS = 10 * MIN;
// Keeps the pot (2 x stake) far below Number.MAX_SAFE_INTEGER when maxStake is 0 (no limit).
export const HARD_MAX_STAKE = 1000000000;

// Anchored: a chat line that quotes a kill message must never match.
export const DEFAULT_KILL_LOG_PATTERN = "^(?:\\S+ \\S+ INF )?GMSG: Player '(?<victim>.+)' killed by '(?<killer>.+)'$";

// ---- config + settings -----------------------------------------------------------------------

export function readConfig(mod) {
  const c = (mod && mod.userConfig) || {};
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const minStake = Math.max(1, Math.floor(num(c.minStake, 10)));
  const rawMax = Math.floor(num(c.maxStake, 10000));
  const maxStake = rawMax > 0 ? Math.min(rawMax, HARD_MAX_STAKE) : HARD_MAX_STAKE;
  return {
    minStake,
    maxStake: Math.max(minStake, maxStake),
    acceptMinutes: Math.min(60, Math.max(1, num(c.acceptMinutes, 2))),
    fightMinutes: Math.min(120, Math.max(1, num(c.fightMinutes, 10))),
    houseCutPercent: Math.min(100, Math.max(0, num(c.houseCutPercent, 5))),
    cooldownMinutes: Math.max(0, num(c.cooldownMinutes, 5)),
    onDisconnect: c.onDisconnect === 'forfeit' ? 'forfeit' : 'refund',
    announce: c.announce !== false,
    arena: parseArena(c.arenaSpot1, c.arenaSpot2),
    killLogPattern: typeof c.killLogPattern === 'string' ? c.killLogPattern : DEFAULT_KILL_LOG_PATTERN,
  };
}

/** "x y z" or "x,y,z" -> {x,y,z}; null when empty or not three numbers. */
export function parseSpot(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const parts = text
    .trim()
    .split(/[\s,;]+/)
    .map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return { x: parts[0], y: parts[1], z: parts[2] };
}

function parseArena(a, b) {
  const one = parseSpot(a);
  const two = parseSpot(b);
  return one && two ? [one, two] : null;
}

async function getSetting(key, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, data.gameServerId);
    const value = res.data.data && res.data.data.value;
    return value === undefined || value === null || value === '' ? fallback : value;
  } catch (err) {
    console.log(`wager-duels: could not read setting ${key}: ${err?.message ?? err}`);
    return fallback;
  }
}

/** Prefix + currency name. `requireEconomy` throws a clear error when the economy is off. */
export async function loadContext(requireEconomy) {
  const [prefix, currency, economyEnabled] = await Promise.all([
    getSetting('commandPrefix', '/'),
    getSetting('currencyName', 'coins'),
    getSetting('economyEnabled', 'false'),
  ]);
  if (requireEconomy && String(economyEnabled) !== 'true') {
    throw new TakaroUserError('The economy is turned off on this server, so wager duels are not available.');
  }
  return { prefix, currency };
}

export function requireUse(pog) {
  if (!checkPermission(pog, USE_PERMISSION)) {
    throw new TakaroUserError('You do not have permission to use wager duels.');
  }
}

export function money(n, currency) {
  return `${Math.floor(Number(n) || 0).toLocaleString('en-US')} ${currency}`;
}

export function formatDuration(ms) {
  const total = Math.max(1, Math.ceil(ms / 60000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return [h ? `${h}h` : '', m ? `${m}m` : ''].filter(Boolean).join(' ');
}

/** Pot and payout: the winner gets both stakes minus the house cut (the cut is rounded up). */
export function payoutOf(stake, houseCutPercent) {
  const pot = stake * 2;
  const cut = Math.ceil((pot * houseCutPercent) / 100);
  return { pot, cut, payout: Math.max(0, pot - cut) };
}

// ---- duel records ----------------------------------------------------------------------------

function parseRow(row) {
  try {
    const value = JSON.parse(row.value);
    if (value && value.id && value.challengerId && value.targetId) return { ...value, rowId: row.id };
  } catch (err) {
    console.error(`wager-duels: ignoring unreadable duel row ${row.id}: ${err}`);
  }
  return null;
}

export async function listDuels() {
  const all = [];
  const limit = 100;
  for (let page = 0; page < 20; page++) {
    const res = await takaro.variable.variableControllerSearch({
      filters: { key: [DUEL_KEY], gameServerId: [data.gameServerId], moduleId: [data.module.moduleId] },
      limit,
      page,
    });
    for (const row of res.data.data) {
      const duel = parseRow(row);
      if (duel) all.push(duel);
    }
    if (res.data.data.length < limit) break;
  }
  return all;
}

export function involves(duel, playerId) {
  return duel.challengerId === playerId || duel.targetId === playerId;
}

export function opponentOf(duel, playerId) {
  return duel.challengerId === playerId
    ? { id: duel.targetId, name: duel.targetName, gameId: duel.targetGameId }
    : { id: duel.challengerId, name: duel.challengerName, gameId: duel.challengerGameId };
}

function toValue(duel) {
  const { rowId, ...rest } = duel;
  return JSON.stringify(rest);
}

export async function createDuel(duel) {
  const res = await takaro.variable.variableControllerCreate({
    key: DUEL_KEY,
    value: toValue(duel),
    gameServerId: data.gameServerId,
    moduleId: data.module.moduleId,
    playerId: duel.challengerId,
  });
  duel.rowId = res.data.data.id;
  return duel;
}

export async function saveDuel(duel) {
  await takaro.variable.variableControllerUpdate(duel.rowId, { value: toValue(duel) });
}

/** Deletes the record of this duel (only if the row still holds this duel). Never throws. */
async function deleteDuel(duel) {
  try {
    const res = await takaro.variable.variableControllerSearch({
      filters: {
        key: [DUEL_KEY],
        gameServerId: [data.gameServerId],
        moduleId: [data.module.moduleId],
        playerId: [duel.challengerId],
      },
    });
    for (const row of res.data.data) {
      const current = parseRow(row);
      if (!current || current.id === duel.id) await takaro.variable.variableControllerDelete(row.id);
    }
  } catch (err) {
    console.error(`wager-duels: could not delete duel ${duel.id}: ${err?.message ?? err}`);
  }
}

// ---- gates -----------------------------------------------------------------------------------

/** Atomic gate. Returns the gate row, or null when someone else already holds it. */
export async function takeGate(key, playerId, ttlMs) {
  const body = {
    key,
    amount: 1,
    expiresAt: new Date(Date.now() + Math.max(ttlMs, 1000)).toISOString(),
    gameServerId: data.gameServerId,
    moduleId: data.module.moduleId,
  };
  if (playerId) body.playerId = playerId;
  const res = await takaro.variable.variableControllerIncrement(body);
  return Number(res.data.data.value) === 1 ? res.data.data : null;
}

/** Deletes a gate row. Never throws: at worst the gate stays shut until it expires. */
export async function releaseGate(gate) {
  if (!gate) return;
  try {
    await takaro.variable.variableControllerDelete(gate.id);
  } catch (err) {
    console.log(`wager-duels: could not release gate ${gate.key}: ${err?.message ?? err}`);
  }
}

async function findGate(key, playerId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [key], gameServerId: [data.gameServerId], moduleId: [data.module.moduleId], playerId: [playerId] },
  });
  return res.data.data[0] || null;
}

async function releasePlayerGate(key, playerId) {
  try {
    await releaseGate(await findGate(key, playerId));
  } catch (err) {
    console.log(`wager-duels: could not release ${key} of ${playerId}: ${err?.message ?? err}`);
  }
}

export function slotTtlMs(cfg) {
  return (cfg.acceptMinutes + cfg.fightMinutes + 60) * MIN;
}
export const takeSlot = (playerId, cfg) => takeGate(SLOT_KEY, playerId, slotTtlMs(cfg));
export const takeIncoming = (playerId, cfg) => takeGate(INCOMING_KEY, playerId, cfg.acceptMinutes * MIN + INCOMING_MARGIN_MS);
export const takeCooldown = (playerId, cfg) => takeGate(COOLDOWN_KEY, playerId, cfg.cooldownMinutes * MIN);
export const releaseIncoming = (playerId) => releasePlayerGate(INCOMING_KEY, playerId);
export const releaseSlot = (playerId) => releasePlayerGate(SLOT_KEY, playerId);
export async function hasSlot(playerId) {
  return Boolean(await findGate(SLOT_KEY, playerId));
}
export const takeOpenGate = (duel) => takeGate(openKey(duel.id), null, DUEL_GATE_TTL_MS);
const takeSettleGate = (duel) => takeGate(settleKey(duel.id), null, DUEL_GATE_TTL_MS);

// ---- messages + money ------------------------------------------------------------------------

export async function pmTo(gameId, message) {
  if (!gameId) return;
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, { message, opts: { recipient: { gameId } } });
  } catch (err) {
    console.log(`wager-duels: pm to ${gameId} failed: ${err?.message ?? err}`);
  }
}

export async function broadcast(message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, { message, opts: {} });
  } catch (err) {
    console.log(`wager-duels: broadcast failed: ${err?.message ?? err}`);
  }
}

/** Pays a player, trying twice. Never throws: returns false (logged for an admin) when both tries fail. */
async function payPlayer(playerId, amount, why) {
  if (!(amount > 0)) return true;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(data.gameServerId, playerId, { currency: amount });
      return true;
    } catch (err) {
      console.error(`wager-duels: paying ${amount} to ${playerId} (${why}) failed, try ${attempt + 1}: ${err?.message ?? err}`);
    }
  }
  console.error(`wager-duels: NOT PAID, fix by hand: ${amount} to ${playerId} (${why})`);
  return false;
}

async function balanceOf(playerId) {
  const pog = await freshPog(playerId);
  return pog && typeof pog.currency === 'number' ? pog.currency : null;
}

/**
 * Takes a stake. Returns false only when nothing was taken. A failed call (timeout, 5xx) may still
 * have taken the money, so the balance is read again: if it dropped by the stake, the stake counts as
 * held and a refund returns it.
 */
export async function holdStake(playerId, amount) {
  const before = await balanceOf(playerId);
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerDeductCurrency(data.gameServerId, playerId, { currency: amount });
    return true;
  } catch (err) {
    console.log(`wager-duels: could not hold ${amount} from ${playerId}: ${err?.message ?? err}`);
    const after = await balanceOf(playerId);
    if (before !== null && after !== null && before - after >= amount) {
      console.error(`wager-duels: the deduct of ${amount} from ${playerId} failed but the money was taken; counting it as held`);
      return true;
    }
    return false;
  }
}

export async function freshPog(playerId) {
  try {
    return (await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(data.gameServerId, playerId)).data.data;
  } catch {
    return null;
  }
}

export async function playerName(playerId, fallback = 'Unknown player') {
  try {
    return (await takaro.player.playerControllerGetOne(playerId)).data.data.name || fallback;
  } catch {
    return fallback;
  }
}

// ---- closing a pending challenge -------------------------------------------------------------

/**
 * Ends a challenge that was not accepted (declined, cancelled, expired, a player left). No money is
 * held yet. Only one closer wins the open gate, so this cannot race an accept.
 * Returns true when this call closed it.
 */
export async function closePending(duel, lines) {
  if (!(await takeOpenGate(duel))) return false;
  await deleteDuel(duel);
  await releaseSlot(duel.challengerId);
  await releaseIncoming(duel.targetId);
  if (lines.challenger) await pmTo(duel.challengerGameId, lines.challenger);
  if (lines.target) await pmTo(duel.targetGameId, lines.target);
  return true;
}

/** Cron clean-up of a pending record whose accept took the open gate and then died before arming. */
export async function dropStuckPending(duel, now) {
  if (duel.status !== 'pending') return false;
  if (now - new Date(duel.acceptBy).getTime() < STUCK_GRACE_MS) return false;
  console.log(`wager-duels: dropping stuck pending duel ${duel.id}`);
  await deleteDuel(duel);
  await releaseSlot(duel.challengerId);
  await releaseIncoming(duel.targetId);
  return true;
}

// ---- settling held stakes --------------------------------------------------------------------

/**
 * Settles an accepted duel exactly once. `outcome` is { winnerId } or { refund: '<why>' }.
 * The settle gate is taken FIRST: of a kill, a timeout, a disconnect and a failed accept running at
 * the same time only one gets past it, so the pot is paid (or refunded) once. A win needs both stakes
 * held; otherwise whatever was held is refunded. Returns true when this call settled it.
 */
export async function settleDuel(duel, outcome, ctx, cfg) {
  if (!(await takeSettleGate(duel))) {
    console.log(`wager-duels: duel ${duel.id} was already settled`);
    // Removes a record left behind when the settling delete failed, so no one can settle it again
    // after the settle gate expires.
    await deleteDuel(duel);
    return false;
  }
  await deleteDuel(duel);

  const held = duel.held || {};
  const bothHeld = Boolean(held.challenger && held.target);
  const { currency } = ctx;

  if (outcome.winnerId && bothHeld && involves(duel, outcome.winnerId)) {
    const winner = duel.challengerId === outcome.winnerId
      ? { id: duel.challengerId, name: duel.challengerName, gameId: duel.challengerGameId }
      : { id: duel.targetId, name: duel.targetName, gameId: duel.targetGameId };
    const loser = opponentOf(duel, outcome.winnerId);
    const { payout, cut } = payoutOf(duel.stake, cfg.houseCutPercent);
    const paid = await payPlayer(winner.id, payout, `wager duel ${duel.id} win`);
    await releaseSlot(duel.challengerId);
    await releaseSlot(duel.targetId);
    const how = outcome.forfeit ? `${loser.name} left the server and forfeits.` : `You beat ${loser.name}.`;
    const cutText = cut > 0 ? ` (house cut ${money(cut, currency)})` : '';
    await pmTo(
      winner.gameId,
      paid ? `${how} You win ${money(payout, currency)}${cutText}.` : `${how} Paying your ${money(payout, currency)} failed. Please tell an admin.`,
    );
    await pmTo(loser.gameId, outcome.forfeit ? `You left during the duel with ${winner.name} and lost your stake.` : `${winner.name} won the wager duel. You lost ${money(duel.stake, currency)}.`);
    if (cfg.announce) {
      await broadcast(
        outcome.forfeit
          ? `${winner.name} wins the wager duel: ${loser.name} left. Pot ${money(payout, currency)}.`
          : `${winner.name} killed ${loser.name} and wins the ${money(payout, currency)} wager duel!`,
      );
    }
    console.log(`wager-duels: duel ${duel.id} won by ${winner.id}, paid ${payout} (cut ${cut}), ok=${paid}`);
    return true;
  }

  // Refund whatever is held.
  const reason = outcome.refund || 'The duel ended without a winner.';
  const refunds = [
    { id: duel.challengerId, gameId: duel.challengerGameId, has: Boolean(held.challenger) },
    { id: duel.targetId, gameId: duel.targetGameId, has: Boolean(held.target) },
  ];
  for (const p of refunds) {
    const ok = p.has ? await payPlayer(p.id, duel.stake, `wager duel ${duel.id} refund`) : true;
    const tail = p.has ? (ok ? ` Your ${money(duel.stake, currency)} is refunded.` : ' Refunding your stake failed. Please tell an admin.') : '';
    await pmTo(p.gameId, `${reason}${tail}`);
  }
  await releaseSlot(duel.challengerId);
  await releaseSlot(duel.targetId);
  console.log(`wager-duels: duel ${duel.id} refunded (${reason})`);
  return true;
}

/**
 * Called by the kill hooks. Victim and killer are lists of candidate player ids (a log line only has
 * names, and names are not unique); the armed duel between one victim and one killer settles.
 */
export async function handleKill(victimIds, killerIds) {
  const victims = (Array.isArray(victimIds) ? victimIds : [victimIds]).filter(Boolean);
  const killers = (Array.isArray(killerIds) ? killerIds : [killerIds]).filter(Boolean);
  if (victims.length === 0 || killers.length === 0) return;
  const duels = (await listDuels()).filter((d) => d.status === 'active' && d.armed);
  let duel = null;
  let killerId = null;
  for (const d of duels) {
    for (const v of victims) {
      if (!involves(d, v)) continue;
      const k = killers.find((id) => id !== v && involves(d, id));
      if (k) {
        duel = d;
        killerId = k;
        break;
      }
    }
    if (duel) break;
  }
  if (!duel) return;
  const now = Date.now();
  if (now > new Date(duel.fightEndsAt).getTime() + KILL_GRACE_MS) {
    console.log(`wager-duels: kill after the fight window of duel ${duel.id}, the timeout refunds it`);
    return;
  }
  const cfg = readConfig(data.module);
  const ctx = await loadContext(false);
  await settleDuel(duel, { winnerId: killerId }, ctx, cfg);
}
