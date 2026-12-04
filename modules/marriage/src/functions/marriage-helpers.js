import { takaro, data, checkPermission, TakaroUserError } from '@takaro/helpers';

export const USE_PERMISSION = 'MARRIAGE_USE';
export const TELEPORT_PERMISSION = 'MARRIAGE_TELEPORT';
export const MANAGE_PERMISSION = 'MARRIAGE_MANAGE';

// One row per married player (playerId = that player). Takaro's unique (key, server, player, module)
// index means a player can never hold two marriage rows.
export const MARRIAGE_KEY = 'marriage_partner';
// One row per proposal: the key names the target, playerId is the proposer, so a pair has one row.
const PROPOSAL_PREFIX = 'marriage_prop_';
// Atomic "busy" gate per player while a wedding, divorce or teleport changes their state or money.
const BUSY_KEY = 'marriage_busy';
const BUSY_TTL_MS = 60000;
const TP_COOLDOWN_KEY = 'marriage_tp_cooldown';
const ANNIVERSARY_PREFIX = 'marriage_anniv_';
const DAY_MS = 86400000;
const PAGE_SIZE = 100;
export const ANY_PLAYER = '*';

function scope() {
  return { gameServerId: data.gameServerId, moduleId: data.module.moduleId };
}

export function requirePermission(permission, text) {
  if (!checkPermission(data.pog, permission)) throw new TakaroUserError(text);
}

async function getSetting(key, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, data.gameServerId);
    return res.data.data.value ?? fallback;
  } catch (err) {
    console.log(`marriage: could not read setting ${key}: ${err?.message ?? err}`);
    return fallback;
  }
}

/** Prefix, currency name and whether the economy is on (fees, gifts and bonuses need it). */
export async function loadContext() {
  const [prefix, currencyName, economy] = await Promise.all([
    getSetting('commandPrefix', '/'),
    getSetting('currencyName', 'coins'),
    getSetting('economyEnabled', 'false'),
  ]);
  return { prefix, currencyName, economy: String(economy) === 'true' };
}

export function money(n, currencyName) {
  return `${Math.floor(Number(n) || 0).toLocaleString('en-US')} ${currencyName}`;
}

/** A whole, positive, safe amount from config, or 0. */
export function safeAmount(n) {
  const v = Math.floor(Number(n));
  return Number.isSafeInteger(v) && v > 0 ? v : 0;
}

/** Fill {name} placeholders and keep it to one chat line. */
export function fill(template, values) {
  let out = String(template);
  for (const [k, v] of Object.entries(values)) out = out.split(`{${k}}`).join(String(v));
  return out.replace(/[\r\n]+/g, ' ').trim();
}

/** 90 min -> "1h 30m". */
export function formatDuration(ms) {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  return parts.join(' ');
}

/** "2026-12-04". */
export function formatDate(iso) {
  return new Date(iso).toISOString().slice(0, 10);
}

function parse(row) {
  try {
    return JSON.parse(row.value);
  } catch {
    console.log(`marriage: row ${row.key} holds unreadable JSON, ignoring it`);
    return null;
  }
}

// ---- players + messages --------------------------------------------------------------------

export async function freshPog(playerId) {
  return (await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(data.gameServerId, playerId)).data.data;
}

export async function playerName(playerId, fallback = 'Someone') {
  try {
    return (await takaro.player.playerControllerGetOne(playerId)).data.data.name;
  } catch {
    return fallback;
  }
}

/** Private message. Without a recipient Takaro would broadcast, so a missing gameId sends nothing. */
export async function pmTo(gameId, message) {
  if (!gameId) return;
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, { message, opts: { recipient: { gameId } } });
  } catch (err) {
    console.log(`marriage: PM failed: ${err?.message ?? err}`);
  }
}

/** PM a player by id, only when they are online. */
export async function pmPlayer(playerId, message) {
  try {
    const pog = await freshPog(playerId);
    if (pog?.online) await pmTo(pog.gameId, message);
  } catch (err) {
    console.log(`marriage: could not PM ${playerId}: ${err?.message ?? err}`);
  }
}

export async function broadcast(message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, { message });
  } catch (err) {
    console.log(`marriage: broadcast failed: ${err?.message ?? err}`);
  }
}

// ---- currency ------------------------------------------------------------------------------

/** Takes currency. Returns false (and takes nothing) when the player cannot pay or the call fails. */
export async function charge(playerId, amount) {
  if (amount <= 0) return true;
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerDeductCurrency(data.gameServerId, playerId, { currency: amount });
    return true;
  } catch (err) {
    console.log(`marriage: charging ${amount} to ${playerId} failed: ${err?.message ?? err}`);
    return false;
  }
}

/** Pays a player, trying twice. Never throws: returns false (and logs it for an admin) when both tries fail. */
export async function pay(playerId, amount, why) {
  if (amount <= 0) return true;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(data.gameServerId, playerId, { currency: amount });
      return true;
    } catch (err) {
      console.error(`marriage: paying ${amount} to ${playerId} (${why}) failed, try ${attempt + 1}: ${err?.message ?? err}`);
    }
  }
  console.error(`marriage: NOT PAID, fix by hand: ${amount} to ${playerId} (${why})`);
  return false;
}

/** Moves currency between two players in one Takaro call (pog row ids): both sides change or neither. */
export async function transfer(fromPogId, toPogId, amount) {
  if (amount <= 0) return false;
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerTransactBetweenPlayers(data.gameServerId, fromPogId, toPogId, {
      currency: amount,
    });
    return true;
  } catch (err) {
    console.log(`marriage: transfer of ${amount} failed: ${err?.message ?? err}`);
    return false;
  }
}

// ---- atomic gates --------------------------------------------------------------------------

/**
 * Takes an atomic gate: the increment is atomic, so of several concurrent callers only one sees 1.
 * Returns the gate row (pass it to releaseGate) or null when someone else holds it. The gate expires
 * by itself after ttlMs, so a crashed run never locks a player for long.
 */
export async function takeGate(key, playerId, ttlMs) {
  const res = await takaro.variable.variableControllerIncrement({
    key,
    amount: 1,
    expiresAt: new Date(Date.now() + Math.max(ttlMs, 1000)).toISOString(),
    ...scope(),
    ...(playerId ? { playerId } : {}),
  });
  return Number(res.data.data.value) === 1 ? res.data.data : null;
}

/** Opens a gate again. Never throws: at worst the gate stays shut until it expires. */
export async function releaseGate(gate) {
  if (!gate) return;
  try {
    await takaro.variable.variableControllerDelete(gate.id);
  } catch (err) {
    console.log(`marriage: could not release gate ${gate.key}: ${err?.message ?? err}`);
  }
}

/**
 * Marks both players busy, or neither. Weddings and divorces hold this, so two proposals accepted
 * at the same time (or a divorce during a wedding) cannot both go through.
 */
export async function lockPair(aId, bId) {
  const ids = [aId, bId].sort();
  const first = await takeGate(BUSY_KEY, ids[0], BUSY_TTL_MS);
  if (!first) return null;
  let second = null;
  try {
    second = await takeGate(BUSY_KEY, ids[1], BUSY_TTL_MS);
  } finally {
    if (!second) await releaseGate(first);
  }
  return second ? [first, second] : null;
}

/** Marks one player busy (same gate as lockPair), so a divorce cannot run while they send a gift. */
export async function takeBusy(playerId) {
  return takeGate(BUSY_KEY, playerId, BUSY_TTL_MS);
}

export async function unlockPair(gates) {
  if (!gates) return;
  for (const g of gates) await releaseGate(g);
}

export async function takeTeleportCooldown(playerId, ms) {
  return takeGate(TP_COOLDOWN_KEY, playerId, ms);
}

/** Milliseconds left on a gate, 0 when it is gone. */
export async function gateLeft(key, playerId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [key], playerId: [playerId], gameServerId: [data.gameServerId], moduleId: [data.module.moduleId] },
  });
  const row = res.data.data[0];
  if (!row?.expiresAt) return 0;
  return Math.max(0, new Date(row.expiresAt).getTime() - Date.now());
}

export const teleportCooldownLeft = (playerId) => gateLeft(TP_COOLDOWN_KEY, playerId);

/** Claims "this anniversary of this couple is paid": true for exactly one caller. */
export async function claimAnniversary(lowerId, sinceIso, day) {
  const key = `${ANNIVERSARY_PREFIX}${new Date(sinceIso).getTime()}_${day}`;
  // Kept for 3 days: the cron job only ever pays the current day, so the claim cannot be needed later.
  return Boolean(await takeGate(key, lowerId, 3 * DAY_MS));
}

// ---- marriages -----------------------------------------------------------------------------

async function marriageRow(playerId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [MARRIAGE_KEY], playerId: [playerId], gameServerId: [data.gameServerId], moduleId: [data.module.moduleId] },
  });
  return res.data.data[0] ?? null;
}

/** The player's marriage as { row, partnerId, partnerName, since }, or null. */
export async function getMarriage(playerId) {
  const row = await marriageRow(playerId);
  if (!row) return null;
  const value = parse(row);
  if (!value?.partnerId) return null;
  return { row, ...value };
}

/** Writes one side of a marriage. Throws when the player already has a marriage row (409). */
async function createSide(playerId, partnerId, partnerName, since) {
  const res = await takaro.variable.variableControllerCreate({
    key: MARRIAGE_KEY,
    value: JSON.stringify({ partnerId, partnerName, since }),
    playerId,
    ...scope(),
  });
  return res.data.data;
}

async function deleteRow(row) {
  try {
    await takaro.variable.variableControllerDelete(row.id);
    return true;
  } catch (err) {
    console.log(`marriage: could not delete ${row.key}: ${err?.message ?? err}`);
    return false;
  }
}

/**
 * The player's marriage only when the partner's row points back with the same wedding date, else null.
 * A one-sided row (a half-finished wedding or divorce) gives no teleport, gift or anniversary.
 */
export async function getCouple(playerId) {
  const mine = await getMarriage(playerId);
  if (!mine) return null;
  const theirs = await getMarriage(mine.partnerId);
  if (!theirs || theirs.partnerId !== playerId || theirs.since !== mine.since) return null;
  return mine;
}

/** Writes both sides. All or nothing: a failure removes the side already written and throws. */
export async function createMarriage(a, b, since) {
  const first = await createSide(a.playerId, b.playerId, b.name, since);
  try {
    await createSide(b.playerId, a.playerId, a.name, since);
  } catch (err) {
    if (!(await deleteRow(first)) && !(await deleteRow(first))) {
      console.error(`marriage: one-sided marriage row ${first.id} left for ${a.playerId}, remove it by hand (forcedivorce)`);
    }
    throw err;
  }
}

/**
 * Removes the player's marriage row and the partner's row when it points back. Never throws.
 * Returns { removed: own row gone, partnerCleared: partner has no row pointing back any more }.
 */
export async function endMarriage(marriage, playerId) {
  if (!(await deleteRow(marriage.row))) return { removed: false, partnerCleared: false };
  try {
    const other = await getMarriage(marriage.partnerId);
    if (!other || other.partnerId !== playerId) return { removed: true, partnerCleared: true };
    return { removed: true, partnerCleared: await deleteRow(other.row) };
  } catch (err) {
    console.log(`marriage: could not clear the partner side of ${playerId}: ${err?.message ?? err}`);
    return { removed: true, partnerCleared: false };
  }
}

/** Every marriage row on this server (each couple appears twice). */
export async function allMarriages() {
  const out = [];
  for (let page = 0; page < 100; page++) {
    const res = await takaro.variable.variableControllerSearch({
      filters: { key: [MARRIAGE_KEY], gameServerId: [data.gameServerId], moduleId: [data.module.moduleId] },
      limit: PAGE_SIZE,
      page,
    });
    const rows = res.data.data;
    for (const row of rows) {
      const value = parse(row);
      if (value?.partnerId) out.push({ row, playerId: row.playerId, ...value });
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return out;
}

// ---- anniversaries -------------------------------------------------------------------------

/** Whole days since the wedding (day 7 starts exactly 7 x 24h after it). */
export function daysMarried(sinceIso, now = Date.now()) {
  return Math.floor((now - new Date(sinceIso).getTime()) / DAY_MS);
}

function rules() {
  const list = Array.isArray(data.module.userConfig.anniversaries) ? data.module.userConfig.anniversaries : [];
  return list.filter((r) => Number.isInteger(r?.everyDays) && r.everyDays > 0);
}

/** The anniversary rule for this day (largest bonus wins), or null. */
export function anniversaryFor(day) {
  if (day <= 0) return null;
  let best = null;
  for (const r of rules()) {
    if (day % r.everyDays !== 0) continue;
    if (!best || safeAmount(r.bonus) > safeAmount(best.bonus)) best = r;
  }
  return best;
}

/** The first anniversary day after `day`, or null when none are configured. */
export function nextAnniversaryDay(day) {
  const list = rules();
  if (!list.length) return null;
  return Math.min(...list.map((r) => (Math.floor(day / r.everyDays) + 1) * r.everyDays));
}

// ---- proposals -----------------------------------------------------------------------------

const proposalKey = (targetId) => `${PROPOSAL_PREFIX}${targetId}`;

function liveProposals(rows) {
  const now = Date.now();
  return rows
    .filter((row) => row.key.startsWith(PROPOSAL_PREFIX))
    .map((row) => ({ row, ...(parse(row) ?? {}) }))
    .filter((p) => p.proposerId && new Date(p.expiresAt).getTime() > now)
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}

/** Proposals to `targetId`, oldest first. */
export async function incomingProposals(targetId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [proposalKey(targetId)], gameServerId: [data.gameServerId], moduleId: [data.module.moduleId] },
    limit: PAGE_SIZE,
  });
  return liveProposals(res.data.data);
}

/** The proposal `proposerId` has open, if any. */
export async function outgoingProposal(proposerId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { playerId: [proposerId], gameServerId: [data.gameServerId], moduleId: [data.module.moduleId] },
    search: { key: [PROPOSAL_PREFIX] },
    limit: PAGE_SIZE,
  });
  return liveProposals(res.data.data)[0] ?? null;
}

/** Stores a proposal. Returns false when this pair already has one (unique index). */
export async function createProposal(proposal) {
  try {
    await takaro.variable.variableControllerCreate({
      key: proposalKey(proposal.targetId),
      value: JSON.stringify(proposal),
      playerId: proposal.proposerId,
      expiresAt: proposal.expiresAt,
      ...scope(),
    });
    return true;
  } catch (err) {
    console.log(`marriage: could not store proposal: ${err?.message ?? err}`);
    return false;
  }
}

/** Removes a proposal. Returns false when it was already gone (expired or handled by a parallel command). */
export async function deleteProposal(proposal) {
  return deleteRow(proposal.row);
}

/** Removes every open proposal to or from these players (after a wedding). Never throws. */
export async function clearProposals(playerIds) {
  for (const id of playerIds) {
    try {
      const [incoming, outgoing] = await Promise.all([incomingProposals(id), outgoingProposal(id)]);
      for (const p of [...incoming, ...(outgoing ? [outgoing] : [])]) await deleteRow(p.row);
    } catch (err) {
      console.log(`marriage: could not clear proposals of ${id}: ${err?.message ?? err}`);
    }
  }
}

/** Picks a proposal by proposer name: exact first, then a unique prefix. No name works only for one. */
export function pickProposal(proposals, wanted, prefix, verb) {
  if (!proposals.length) throw new TakaroUserError('Nobody has proposed to you.');
  if (!wanted || wanted === ANY_PLAYER) {
    if (proposals.length === 1) return proposals[0];
    const names = proposals.map((p) => p.proposerName).join(', ');
    throw new TakaroUserError(`Several players proposed to you: ${names}. Type ${prefix}${verb} <name>.`);
  }
  const needle = String(wanted).toLowerCase();
  const exact = proposals.find((p) => String(p.proposerName).toLowerCase() === needle);
  if (exact) return exact;
  const partial = proposals.filter((p) => String(p.proposerName).toLowerCase().startsWith(needle));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new TakaroUserError(`Several proposals match "${wanted}": ${partial.map((p) => p.proposerName).join(', ')}. Type more of the name.`);
  }
  throw new TakaroUserError(`You have no proposal from "${wanted}".`);
}
