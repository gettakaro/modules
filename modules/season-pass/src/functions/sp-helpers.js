import { takaro, data, checkPermission } from '@takaro/helpers';

export const USE_PERMISSION = 'SEASON_PASS_USE';
export const PREMIUM_PERMISSION = 'SEASON_PASS_PREMIUM';
export const MULTIPLIER_PERMISSION = 'SEASON_PASS_XP_MULTIPLIER';
export const MANAGE_PERMISSION = 'SEASON_PASS_MANAGE';
// Our own payouts carry this reason, so other modules can tell them apart.
export const REWARD_REASON = 'Season pass';

// One row per installation: { current, previous, stopped, count, token }.
export const SEASON_KEY = 'sp_season';
// Per player, per season (the season id is part of the key, so an old season never leaks into a new one).
// A domain holds a limited number of variables, so a player costs few rows: one XP counter and one
// claim counter per track per season; everything else is short-lived.
export const XP_PREFIX = 'sp_xp:';
// sp_claimed:<season>:<track> = how many tiers of that track the player claimed (tiers 1..value).
export const CLAIM_PREFIX = 'sp_claimed:';
export const DAY_PREFIX = 'sp_day:';
const LOGIN_PREFIX = 'sp_login:';
const PVP_PREFIX = 'sp_pvp:';
// Rewards that could not be paid or given: one row per failed delivery, kept until delivered.
export const PENDING_PREFIX = 'sp_pending:';
const CLAIM_LOCK_KEY = 'sp_claimlock';
const TICK_PREFIX = 'sp_tick:';
const LASTTICK_KEY = 'sp_lasttick';

export const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 100;
const TICK_SLOT_MIN = 5;
// A longer gap between two cron runs means the server or Takaro was down: never credit more than this.
const MAX_TICK_CREDIT_MIN = 15;
// A run is cut off after 30 s, so a lock this old belongs to a run that is gone.
const CLAIM_LOCK_MS = 35000;
// A kill reported by two events (death event and log line) counts once.
const MIN_PVP_GATE_MS = 10000;
const MAX_MULTIPLIER = 10;
export const MAX_ADMIN_XP = 1000000;
export const MAX_CLAIMS_PER_RUN = 10;
const MAX_PENDING_TRIES = 10;
const MAX_PENDING_PER_RUN = 10;
// Saved rewards do not wait forever: they would fill the domain's variable quota.
const PENDING_KEEP_MS = 30 * DAY_MS;
const MAX_RANKING_PAGES = 50;
export const PAGE_LINES = 5;
// 7 Days to Die sends every chat line as a log line too (gettakaro/takaro#8099): text a player types must
// never count as a kill.
const CHAT_MARK = "Chat (from '";

// ---- small utils ---------------------------------------------------------------------------

export function int(value, fallback, min, max) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function oneLine(text) {
  return String(text ?? '')
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .trim();
}

export function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString('en-US');
}

export function formatDuration(ms) {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60000));
  const d = Math.floor(totalMinutes / 1440);
  const h = Math.floor((totalMinutes % 1440) / 60);
  const m = totalMinutes % 60;
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

function splitList(text) {
  return String(text ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function httpStatus(err) {
  const status = err?.response?.status ?? err?.status;
  if (status) return Number(status);
  const match = /status code (\d{3})/.exec(String(err?.message ?? ''));
  return match ? Number(match[1]) : null;
}

/** True only for a clear refusal (4xx, not a timeout): then nothing happened. */
export function wasRefused(err) {
  const status = httpStatus(err);
  return status !== null && status >= 400 && status < 500 && status !== 408;
}

export function errText(err) {
  return err?.response?.data?.meta?.error?.message ?? err?.message ?? String(err);
}

/** True when an event carries text a player typed in chat (see CHAT_MARK). */
export function looksLikeChat(eventData) {
  try {
    return JSON.stringify(eventData ?? {}).includes(CHAT_MARK);
  } catch {
    return true;
  }
}

// ---- config --------------------------------------------------------------------------------

function cleanItems(list) {
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r.item !== 'string' || !r.item.trim()) continue;
    out.push({ item: r.item.trim(), amount: int(r.amount ?? 1, 1, 1, 100000), quality: r.quality ? String(r.quality) : '' });
  }
  return out;
}

export function normalizeConfig(raw) {
  const tierCount = int(raw.tierCount ?? 20, 20, 1, 100);
  const custom = new Map();
  for (const row of Array.isArray(raw.tiers) ? raw.tiers : []) {
    if (!row || typeof row !== 'object') continue;
    const tier = Math.floor(Number(row.tier));
    // First row wins on a duplicate tier number.
    if (!Number.isInteger(tier) || tier < 1 || tier > tierCount || custom.has(tier)) continue;
    custom.set(tier, {
      f: { currency: int(row.freeCurrency, 0, 0, 1e9), items: cleanItems(row.freeItems) },
      p: { currency: int(row.premiumCurrency, 0, 0, 1e9), items: cleanItems(row.premiumItems) },
    });
  }
  const broadcast = ['off', 'lastTier', 'all'].includes(raw.tierUpBroadcast) ? raw.tierUpBroadcast : 'lastTier';
  return {
    seasonName: oneLine(raw.seasonName).slice(0, 40) || 'Season {n}',
    seasonLengthDays: int(raw.seasonLengthDays ?? 30, 30, 1, 365),
    autoRestart: raw.autoRestart ?? true,
    claimGraceDays: int(raw.claimGraceDays ?? 7, 7, 0, 30),
    xpPerTier: int(raw.xpPerTier ?? 500, 500, 1, 1e9),
    tierCount,
    freeCurrency: int(raw.freeCurrency ?? 100, 100, 0, 1e9),
    premiumCurrency: int(raw.premiumCurrency ?? 250, 250, 0, 1e9),
    custom,
    playtimeXp: int(raw.playtimeXp ?? 10, 10, 0, 1e6),
    playtimeMinutes: int(raw.playtimeMinutes ?? 10, 10, 5, 1440),
    mobKillXp: int(raw.mobKillXp ?? 2, 2, 0, 1e6),
    killEntityFilter: splitList(raw.killEntityFilter),
    pvpKillXp: int(raw.pvpKillXp ?? 25, 25, 0, 1e6),
    pvpRepeatCooldownMinutes: int(raw.pvpRepeatCooldownMinutes ?? 30, 30, 0, 10080),
    killLogPattern: typeof raw.killLogPattern === 'string' ? raw.killLogPattern.trim() : '',
    dailyLoginXp: int(raw.dailyLoginXp ?? 50, 50, 0, 1e6),
    dailyXpCap: int(raw.dailyXpCap ?? 1000, 1000, 0, 1e9),
    dayResetHourUtc: int(raw.dayResetHourUtc ?? 0, 0, 0, 23),
    requirePermission: raw.requirePermission === true,
    tierUpBroadcast: broadcast,
    remindOnJoin: raw.remindOnJoin ?? true,
  };
}

/** The reward of one tier on one track ('f' free, 'p' premium). A custom row replaces the default completely. */
export function rewardFor(cfg, tier, track) {
  const row = cfg.custom.get(tier);
  if (row) return row[track];
  return { currency: track === 'p' ? cfg.premiumCurrency : cfg.freeCurrency, items: [] };
}

export function hasReward(reward) {
  return reward.currency > 0 || reward.items.length > 0;
}

export function tierOf(cfg, xp) {
  return Math.min(cfg.tierCount, Math.max(0, Math.floor((Number(xp) || 0) / cfg.xpPerTier)));
}

// ---- context -------------------------------------------------------------------------------

export function createContext(d = data) {
  return {
    gameServerId: d.gameServerId,
    moduleId: d.module.moduleId,
    cfg: normalizeConfig(d.module.userConfig || {}),
    nowMs: Date.now(),
    settings: {},
  };
}

export async function getSetting(ctx, key, fallback) {
  if (!(key in ctx.settings)) {
    try {
      const res = await takaro.settings.settingsControllerGetOne(key, ctx.gameServerId);
      const value = res.data.data.value;
      ctx.settings[key] = value === undefined || value === null || value === '' ? fallback : value;
    } catch (err) {
      console.error(`season-pass: could not read setting ${key}: ${errText(err)}`);
      ctx.settings[key] = fallback;
    }
  }
  return ctx.settings[key];
}

export async function texts(ctx) {
  return {
    prefix: await getSetting(ctx, 'commandPrefix', '/'),
    currency: await getSetting(ctx, 'currencyName', 'coins'),
  };
}

export async function economyOn(ctx) {
  return String(await getSetting(ctx, 'economyEnabled', 'false')) === 'true';
}

// ---- permissions ---------------------------------------------------------------------------

export function canUse(ctx, pog) {
  return !ctx.cfg.requirePermission || Boolean(checkPermission(pog, USE_PERMISSION));
}

export function hasPremium(pog) {
  return Boolean(checkPermission(pog, PREMIUM_PERMISSION));
}

export function canManage(pog) {
  return Boolean(checkPermission(pog, MANAGE_PERMISSION));
}

function multiplierOf(pog) {
  const perm = checkPermission(pog, MULTIPLIER_PERMISSION);
  const count = perm && typeof perm === 'object' ? Math.floor(Number(perm.count)) : 0;
  return Number.isFinite(count) && count > 1 ? Math.min(MAX_MULTIPLIER, count) : 1;
}

export async function getPog(ctx, playerId) {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(ctx.gameServerId, playerId);
  return res.data.data;
}

/** A player record that carries roles (search results may not): needed for permission checks. */
async function pogWithRoles(ctx, playerId, pog) {
  return pog && Array.isArray(pog.roles) ? pog : getPog(ctx, playerId);
}

// ---- messages ------------------------------------------------------------------------------

export async function pmTo(ctx, gameId, message) {
  if (!gameId) return;
  try {
    await takaro.gameserver.gameServerControllerSendMessage(ctx.gameServerId, {
      message: oneLine(message),
      opts: { recipient: { gameId } },
    });
  } catch (err) {
    console.log(`season-pass: PM failed: ${errText(err)}`);
  }
}

export async function broadcast(ctx, message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(ctx.gameServerId, { message: oneLine(message) });
  } catch (err) {
    console.log(`season-pass: broadcast failed: ${errText(err)}`);
  }
}

export async function playerName(playerId) {
  try {
    const res = await takaro.player.playerControllerGetOne(playerId);
    return res.data.data.name || 'Unknown';
  } catch {
    return 'Unknown';
  }
}

async function playerNames(ids) {
  const names = new Map();
  for (let i = 0; i < ids.length; i += PAGE_SIZE) {
    const chunk = ids.slice(i, i + PAGE_SIZE);
    try {
      const res = await takaro.player.playerControllerSearch({ filters: { id: chunk }, limit: chunk.length });
      for (const p of res.data.data) names.set(p.id, p.name);
    } catch (err) {
      console.error(`season-pass: could not load player names: ${errText(err)}`);
    }
  }
  return names;
}

export async function onlinePogs(ctx) {
  const out = [];
  for (let page = 0; page < 100; page++) {
    const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
      filters: { gameServerId: [ctx.gameServerId], online: [true] },
      limit: PAGE_SIZE,
      page,
    });
    out.push(...res.data.data);
    if (res.data.data.length < PAGE_SIZE) break;
  }
  return out;
}

// ---- variables -----------------------------------------------------------------------------

function rowInt(row) {
  const n = Math.floor(Number(row?.value));
  return Number.isFinite(n) ? n : 0;
}

/** Atomic add. `expiresAt` only applies when the row is created; a live row keeps its expiry. */
async function increment(ctx, key, amount, playerId, expiresAtMs) {
  const body = { key, amount, gameServerId: ctx.gameServerId, moduleId: ctx.moduleId };
  if (playerId) body.playerId = playerId;
  if (expiresAtMs) body.expiresAt = new Date(expiresAtMs).toISOString();
  const res = await takaro.variable.variableControllerIncrement(body);
  return { row: res.data.data, value: Number(res.data.data.value) };
}

/**
 * Runs `work` only for the winner of an atomic once-gate. When `work` was clearly refused (nothing
 * happened) the gate is given back; on an unclear failure it stays taken, so nothing counts twice.
 */
async function onceGated(ctx, key, playerId, expiresAtMs, work) {
  const { row, value } = await increment(ctx, key, 1, playerId, expiresAtMs);
  if (value !== 1) return false;
  try {
    await work();
  } catch (err) {
    if (wasRefused(err)) {
      // Delete, not -1: a racing loser may have pushed it to 2, and -1 would leave it blocked.
      await takaro.variable.variableControllerDelete(row.id).catch((e) =>
        console.error(`season-pass: could not give back gate ${key} for ${playerId}: ${errText(e)}`),
      );
    } else {
      console.error(`season-pass: ${key} for ${playerId} gave no clear answer, not retried: ${errText(err)}`);
    }
    throw err;
  }
  return true;
}

/** Every row this installation keeps for one player. */
async function playerRows(ctx, playerId) {
  const rows = [];
  for (let page = 0; page < 20; page++) {
    const res = await takaro.variable.variableControllerSearch({
      filters: { gameServerId: [ctx.gameServerId], moduleId: [ctx.moduleId], playerId: [playerId] },
      limit: PAGE_SIZE,
      page,
    });
    rows.push(...res.data.data);
    if (res.data.data.length < PAGE_SIZE) break;
  }
  return rows;
}

/**
 * What one player has: { xp: Map seasonId -> xp, claimed: Map 'seasonId:track' -> tiers claimed,
 * dayXp: Map 'seasonId:day' -> xp, pending: [rows] }.
 */
export async function playerSnapshot(ctx, playerId) {
  const snap = { xp: new Map(), claimed: new Map(), dayXp: new Map(), pending: [] };
  for (const row of await playerRows(ctx, playerId)) {
    const key = String(row.key);
    if (key.startsWith(XP_PREFIX)) snap.xp.set(key.slice(XP_PREFIX.length), Math.max(0, rowInt(row)));
    else if (key.startsWith(CLAIM_PREFIX)) snap.claimed.set(key.slice(CLAIM_PREFIX.length), Math.max(0, rowInt(row)));
    else if (key.startsWith(DAY_PREFIX)) snap.dayXp.set(key.slice(DAY_PREFIX.length), Math.max(0, rowInt(row)));
    else if (key.startsWith(PENDING_PREFIX)) snap.pending.push(row);
  }
  return snap;
}

// ---- season state --------------------------------------------------------------------------

function cleanSeason(s) {
  if (!s || typeof s !== 'object') return null;
  if (typeof s.id !== 'string' || !s.id) return null;
  if (!Number.isFinite(Number(s.startMs)) || !Number.isFinite(Number(s.endMs))) return null;
  const season = { id: s.id, n: int(s.n, 1, 1, 1e9), name: oneLine(s.name) || 'Season', startMs: Number(s.startMs), endMs: Number(s.endMs) };
  if (Number.isFinite(Number(s.endedMs))) season.endedMs = Number(s.endedMs);
  return season;
}

/** { row, state }: state = { current, previous, stopped, count }. A missing or broken row means "no season yet". */
export async function loadState(ctx) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [SEASON_KEY], gameServerId: [ctx.gameServerId], moduleId: [ctx.moduleId] },
  });
  const row = res.data.data.find((r) => !r.playerId) ?? null;
  let value = {};
  if (row) {
    try {
      value = JSON.parse(row.value) || {};
    } catch (err) {
      console.error(`season-pass: the season row is not readable, treating it as "no season": ${errText(err)}`);
    }
  }
  return {
    row,
    state: {
      current: cleanSeason(value.current),
      previous: cleanSeason(value.previous),
      stopped: value.stopped === true,
      count: int(value.count, 0, 0, 1e9),
      token: typeof value.token === 'string' ? value.token : '',
    },
  };
}

/**
 * Writes the season state only when nobody changed it since `loaded` was read (compare-and-swap on the
 * row version). Two starts, or a cron rollover racing an admin command: exactly one wins.
 * Returns true when this write is the stored state, false when another writer won.
 */
async function writeState(ctx, loaded, state) {
  const token = `${ctx.nowMs}-${Math.random().toString(36).slice(2)}`;
  const value = JSON.stringify({ ...state, token });
  try {
    if (loaded.row) {
      await takaro.variable.variableControllerUpdate(loaded.row.id, { value, version: loaded.row.version });
    } else {
      await takaro.variable.variableControllerCreate({ key: SEASON_KEY, value, gameServerId: ctx.gameServerId, moduleId: ctx.moduleId });
    }
    return true;
  } catch (err) {
    if (httpStatus(err) === 409) return false;
    if (wasRefused(err)) throw err;
    // No clear answer: the stored token tells whether our write landed.
    const after = await loadState(ctx);
    return after.state.token === token;
  }
}

function newSeason(ctx, n, days) {
  const length = int(days, ctx.cfg.seasonLengthDays, 1, 365);
  return {
    id: `${n}-${ctx.nowMs.toString(36)}`,
    n,
    name: ctx.cfg.seasonName.replace(/\{n\}/g, String(n)),
    startMs: ctx.nowMs,
    endMs: ctx.nowMs + length * DAY_MS,
  };
}

/** Starts a season. Returns the season, or null when another writer changed the state first. */
export async function startSeason(ctx, loaded, days) {
  const season = newSeason(ctx, loaded.state.count + 1, days);
  const won = await writeState(ctx, loaded, {
    current: season,
    previous: loaded.state.previous,
    stopped: false,
    count: season.n,
  });
  return won ? season : null;
}

/**
 * Ends the running season in ONE write: the season moves to `previous` and, with `restart`, the next one
 * starts in the same write. Nothing is deleted: season rows are keyed by season id and expire by themselves.
 * Returns { ended, next } or null when another writer changed the state first.
 */
export async function endSeason(ctx, loaded, { restart, stopped }) {
  const ended = { ...loaded.state.current, endedMs: ctx.nowMs };
  const next = restart ? newSeason(ctx, loaded.state.count + 1) : null;
  const won = await writeState(ctx, loaded, {
    current: next,
    previous: ended,
    stopped: Boolean(stopped),
    count: next ? next.n : loaded.state.count,
  });
  return won ? { ended, next } : null;
}

/** The season whose rewards can still be claimed after it ended, or null. */
export function graceSeason(ctx, state) {
  const p = state.previous;
  if (!p || !Number.isFinite(p.endedMs)) return null;
  return ctx.nowMs < p.endedMs + ctx.cfg.claimGraceDays * DAY_MS ? p : null;
}

/**
 * Season rows expire by themselves once the claim window is over: ending a season deletes nothing.
 * (A season ended early by hand keeps its rows until the planned end has passed, which is harmless.)
 */
function seasonExpiry(ctx, season) {
  return season.endMs + (ctx.cfg.claimGraceDays + 2) * DAY_MS;
}

/** Rows that only matter for one XP day expire an hour after that day. */
function dayExpiry(ctx) {
  const reset = ctx.cfg.dayResetHourUtc * 3600000;
  return (Math.floor((ctx.nowMs - reset) / DAY_MS) + 1) * DAY_MS + reset + 3600000;
}

export async function announceStart(ctx, season) {
  const t = await texts(ctx);
  const days = Math.max(1, Math.round((season.endMs - season.startMs) / DAY_MS));
  await broadcast(
    ctx,
    `${season.name} has started! Play to earn XP and climb ${ctx.cfg.tierCount} reward tiers in ${days} day${days === 1 ? '' : 's'}. Type ${t.prefix}pass`,
  );
}

export async function announceEnd(ctx, season) {
  const t = await texts(ctx);
  let top = [];
  try {
    top = (await ranking(ctx, season)).slice(0, 3);
  } catch (err) {
    console.error(`season-pass: could not read the final standings of ${season.name}: ${errText(err)}`);
  }
  if (top.length === 0) {
    await broadcast(ctx, `${season.name} is over!`);
  } else {
    const names = await playerNames(top.map((r) => r.playerId));
    const list = top.map((r, i) => `${i + 1}. ${names.get(r.playerId) || 'Unknown'} (tier ${tierOf(ctx.cfg, r.xp)})`).join(', ');
    await broadcast(ctx, `${season.name} is over! Top players: ${list}`);
  }
  const days = ctx.cfg.claimGraceDays;
  if (days > 0) {
    await broadcast(ctx, `Unclaimed rewards of ${season.name} can be claimed with ${t.prefix}passclaim for ${days} more day${days === 1 ? '' : 's'}.`);
  }
}

// ---- XP ------------------------------------------------------------------------------------

/** The XP day a moment belongs to: a UTC date that rolls over at `dayResetHourUtc`. */
export function dayKey(ctx) {
  return new Date(ctx.nowMs - ctx.cfg.dayResetHourUtc * 3600000).toISOString().slice(0, 10);
}

/**
 * Adds season XP to one player. Every counter is an atomic increment, so a cron run and a kill hook at
 * the same moment never lose an update, and the daily cap holds under races.
 * opts: pog, capped (default true), multiply (default true).
 * Returns { granted, xp, tierBefore, tierAfter }.
 */
export async function grantXp(ctx, season, playerId, base, opts = {}) {
  const none = { granted: 0, xp: null, tierBefore: 0, tierAfter: 0 };
  let amount = Math.floor(Number(base));
  if (!playerId || !Number.isFinite(amount) || amount <= 0) return none;
  const capped = opts.capped !== false;
  let pog = opts.pog;
  if (opts.multiply !== false) {
    pog = await pogWithRoles(ctx, playerId, pog);
    if (!canUse(ctx, pog)) return none;
    amount *= multiplierOf(pog);
  }

  let granted = amount;
  let capReached = false;
  const cap = ctx.cfg.dailyXpCap;
  const dayRow = `${DAY_PREFIX}${season.id}:${dayKey(ctx)}`;
  if (capped && cap > 0) {
    const day = await increment(ctx, dayRow, amount, playerId, dayExpiry(ctx));
    const over = day.value - cap;
    if (over > 0) granted = Math.max(0, amount - over);
    // Only the add that crosses the cap tells the player.
    capReached = over >= 0 && day.value - amount < cap;
  }

  let xp = null;
  if (granted > 0) {
    try {
      xp = (await increment(ctx, `${XP_PREFIX}${season.id}`, granted, playerId, seasonExpiry(ctx, season))).value;
    } catch (err) {
      if (capped && cap > 0 && wasRefused(err)) {
        // Nothing was added: give today's allowance back.
        await increment(ctx, dayRow, -amount, playerId).catch((e) =>
          console.error(`season-pass: could not give back ${amount} of today's XP allowance to ${playerId}: ${errText(e)}`),
        );
      }
      throw err;
    }
  }

  const result = { granted, xp, tierBefore: 0, tierAfter: 0 };
  if (xp !== null) {
    result.tierBefore = tierOf(ctx.cfg, xp - granted);
    result.tierAfter = tierOf(ctx.cfg, xp);
  }
  if (result.tierAfter > result.tierBefore || capReached) {
    if (!pog) pog = await getPog(ctx, playerId).catch(() => null);
    const t = await texts(ctx);
    if (result.tierAfter > result.tierBefore) {
      await pmTo(ctx, pog?.gameId, `You reached tier ${result.tierAfter} of ${season.name}! Type ${t.prefix}passclaim to get your reward.`);
      const last = result.tierAfter === ctx.cfg.tierCount;
      if (ctx.cfg.tierUpBroadcast === 'all' || (ctx.cfg.tierUpBroadcast === 'lastTier' && last)) {
        const name = await playerName(playerId);
        await broadcast(
          ctx,
          last ? `${name} completed all ${ctx.cfg.tierCount} tiers of ${season.name}!` : `${name} reached tier ${result.tierAfter} of ${season.name}!`,
        );
      }
    }
    if (capReached) await pmTo(ctx, pog?.gameId, `You reached today's season XP limit (${fmt(cap)} XP). More XP after the daily reset.`);
  }
  return result;
}

/**
 * Admin change of a player's XP: no cap, no multiplier. A removal never takes the total below 0.
 * Returns { change, xp }.
 */
export async function adminXp(ctx, season, playerId, amount) {
  const key = `${XP_PREFIX}${season.id}`;
  if (amount > 0) {
    const res = await grantXp(ctx, season, playerId, amount, { capped: false, multiply: false });
    return { change: res.granted, xp: res.xp };
  }
  const snap = await playerSnapshot(ctx, playerId);
  const take = Math.min(-amount, snap.xp.get(season.id) ?? 0);
  if (take <= 0) return { change: 0, xp: snap.xp.get(season.id) ?? 0 };
  const after = (await increment(ctx, key, -take, playerId, seasonExpiry(ctx, season))).value;
  if (after >= 0) return { change: -take, xp: after };
  // Another removal ran at the same moment: put back what went below 0.
  const fixed = (await increment(ctx, key, -after, playerId)).value;
  return { change: -(take + after), xp: Math.max(0, fixed) };
}

/** XP for the first time a player is seen on an XP day (join hook or hourly cron check): once per day. */
export async function dailyLogin(ctx, season, pog) {
  if (ctx.cfg.dailyLoginXp <= 0) return false;
  const key = `${LOGIN_PREFIX}${season.id}:${dayKey(ctx)}`;
  return onceGated(ctx, key, pog.playerId, dayExpiry(ctx), () => grantXp(ctx, season, pog.playerId, ctx.cfg.dailyLoginXp, { pog }));
}

/** A PvP kill: never a self-kill, and the same victim only counts again after the cooldown. */
export async function pvpKill(ctx, season, killerPog, victimPlayerId) {
  if (ctx.cfg.pvpKillXp <= 0) return false;
  if (!killerPog || !victimPlayerId || killerPog.playerId === victimPlayerId) return false;
  const ttl = Math.max(MIN_PVP_GATE_MS, ctx.cfg.pvpRepeatCooldownMinutes * 60000);
  return onceGated(ctx, `${PVP_PREFIX}${season.id}:${victimPlayerId}`, killerPog.playerId, ctx.nowMs + ttl, () =>
    grantXp(ctx, season, killerPog.playerId, ctx.cfg.pvpKillXp, { pog: killerPog }),
  );
}

export function mobKillCounts(ctx, eventData) {
  if (ctx.cfg.mobKillXp <= 0 || looksLikeChat(eventData)) return false;
  const entity = String(eventData?.entity ?? '').toLowerCase();
  // Player kills are PvP: they count in the death hook (with the repeat cooldown), never here.
  if (entity === 'player' || entity.endsWith(':player')) return false;
  const wanted = ctx.cfg.killEntityFilter;
  return wanted.length === 0 || wanted.some((w) => entity.includes(w));
}

/**
 * One cron run per 5-minute slot does the work: an overlapping or doubled run loses the gate.
 * Returns how many playtime blocks (`playtimeMinutes` on the clock) ended since the last run, or null
 * when another run has this slot. Every player online at a run that ends a block gets `playtimeXp`
 * for it: no per-player playtime row is needed.
 */
export async function takeTick(ctx) {
  const slotMs = TICK_SLOT_MIN * 60000;
  const slot = Math.floor(ctx.nowMs / slotMs);
  const rows = await takaro.variable.variableControllerSearch({
    filters: { key: [LASTTICK_KEY], gameServerId: [ctx.gameServerId], moduleId: [ctx.moduleId] },
  });
  if ((await increment(ctx, `${TICK_PREFIX}${slot}`, 1, null, ctx.nowMs + 3 * slotMs)).value !== 1) return null;
  const last = rows.data.data[0];
  let lastMs = last ? Number(last.value) : NaN;
  if (!Number.isFinite(lastMs) || lastMs > ctx.nowMs) lastMs = ctx.nowMs - slotMs;
  // A long gap means the server or Takaro was down: never credit more than MAX_TICK_CREDIT_MIN.
  lastMs = Math.max(lastMs, ctx.nowMs - MAX_TICK_CREDIT_MIN * 60000);
  const blockMs = ctx.cfg.playtimeMinutes * 60000;
  const blocks = Math.max(0, Math.floor(ctx.nowMs / blockMs) - Math.floor(lastMs / blockMs));
  const value = String(ctx.nowMs);
  try {
    if (last) await takaro.variable.variableControllerUpdate(last.id, { value });
    else await takaro.variable.variableControllerCreate({ key: LASTTICK_KEY, value, gameServerId: ctx.gameServerId, moduleId: ctx.moduleId });
  } catch (err) {
    // Only the next credit is affected (it is capped anyway).
    console.error(`season-pass: could not save the tick time: ${errText(err)}`);
  }
  return blocks;
}

// ---- leaderboard ---------------------------------------------------------------------------

/** [{ playerId, xp }] of one season, best first. One XP row per player keeps this cheap. */
export async function ranking(ctx, season) {
  const rows = [];
  for (let page = 0; page < MAX_RANKING_PAGES; page++) {
    const res = await takaro.variable.variableControllerSearch({
      filters: { key: [`${XP_PREFIX}${season.id}`], gameServerId: [ctx.gameServerId], moduleId: [ctx.moduleId] },
      limit: PAGE_SIZE,
      page,
    });
    rows.push(...res.data.data);
    if (res.data.data.length < PAGE_SIZE) break;
    if (page === MAX_RANKING_PAGES - 1) console.log(`season-pass: leaderboard cut off at ${rows.length} players`);
  }
  return rows
    .filter((row) => row.playerId && rowInt(row) > 0)
    .map((row) => ({ playerId: row.playerId, xp: rowInt(row) }))
    .sort((x, y) => y.xp - x.xp || (x.playerId < y.playerId ? -1 : 1));
}

export async function namesOf(playerIds) {
  return playerNames(playerIds);
}

// ---- rewards -------------------------------------------------------------------------------

async function itemLabel(itemId) {
  try {
    const res = await takaro.item.itemControllerFindOne(itemId);
    return res.data.data.name || itemId;
  } catch {
    return itemId;
  }
}

/** "100 coins, 2x Diamond" */
export async function describeReward(reward, currency) {
  const parts = [];
  if (reward.currency > 0) parts.push(`${fmt(reward.currency)} ${currency}`);
  for (const it of reward.items) parts.push(`${it.amount}x ${await itemLabel(it.item)}`);
  return parts.length ? parts.join(', ') : 'nothing';
}

/**
 * What a player can claim in one season. Tiers are claimed in order per track, so "claimed" is one
 * number per track. Returns { reached, open, locked }: `open` counts rewards the player can claim now,
 * `locked` premium rewards reached without the premium pass (tiers without a reward are not counted).
 */
export function openRewards(cfg, season, snap, premium) {
  const reached = tierOf(cfg, snap.xp.get(season.id) ?? 0);
  const count = (track) => {
    let n = 0;
    for (let tier = (snap.claimed.get(`${season.id}:${track}`) ?? 0) + 1; tier <= reached; tier++) {
      if (hasReward(rewardFor(cfg, tier, track))) n++;
    }
    return n;
  };
  const premiumOpen = count('p');
  return { reached, open: count('f') + (premium ? premiumOpen : 0), locked: premium ? 0 : premiumOpen };
}

/** Gives items one by one. { given: [{label, amount}], refused: [items], unclear: n } */
async function giveItems(ctx, playerId, items) {
  const out = { given: [], refused: [], unclear: 0 };
  for (const it of items) {
    try {
      await takaro.gameserver.gameServerControllerGiveItem(ctx.gameServerId, playerId, {
        name: it.item,
        amount: it.amount,
        // The API requires quality; '' means the game's default.
        quality: it.quality ?? '',
      });
      out.given.push({ label: await itemLabel(it.item), amount: it.amount });
    } catch (err) {
      if (wasRefused(err)) {
        out.refused.push(it);
        console.error(`season-pass: giving ${it.amount}x ${it.item} to ${playerId} refused, saved for a retry: ${errText(err)}`);
      } else {
        // May have arrived: never hand it out again.
        out.unclear++;
        console.error(`season-pass: UNCLEAR item give ${it.amount}x ${it.item} to ${playerId}, check by hand: ${errText(err)}`);
      }
    }
  }
  return out;
}

/** 'paid' | 'refused' (nothing was paid) | 'unclear' (may have been paid: never pay again). */
async function payCurrency(ctx, playerId, amount, why) {
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(ctx.gameServerId, playerId, {
      currency: amount,
      source: 'reward',
      reason: `${REWARD_REASON}: ${why}`,
    });
    return 'paid';
  } catch (err) {
    if (wasRefused(err)) {
      console.error(`season-pass: payout of ${amount} (${why}) to ${playerId} refused, saved for a retry: ${errText(err)}`);
      return 'refused';
    }
    console.error(`season-pass: UNCLEAR payout of ${amount} (${why}) to ${playerId}, check by hand: ${errText(err)}`);
    return 'unclear';
  }
}

/**
 * Saves a reward part that was surely NOT delivered ({ currency } or { items }) for a retry with
 * passclaim. Returns false when it could not be saved.
 */
async function savePending(ctx, playerId, part, tries, why) {
  try {
    await takaro.variable.variableControllerCreate({
      key: `${PENDING_PREFIX}${ctx.nowMs}-${Math.random().toString(36).slice(2, 10)}`,
      value: JSON.stringify({ ...part, tries, why }),
      gameServerId: ctx.gameServerId,
      moduleId: ctx.moduleId,
      playerId,
      expiresAt: new Date(ctx.nowMs + PENDING_KEEP_MS).toISOString(),
    });
    return true;
  } catch (err) {
    console.error(`season-pass: UNPAID ${JSON.stringify(part)} of ${why} for ${playerId}: could not save it: ${errText(err)}`);
    return false;
  }
}

/** Pays currency, or saves it when the economy is off or Takaro refused. Never throws. */
async function payOrSave(ctx, playerId, amount, tries, why, economy, out) {
  const paid = economy ? await payCurrency(ctx, playerId, amount, why) : 'refused';
  if (paid === 'paid') out.currency += amount;
  else if (paid === 'unclear') out.unclear++;
  else if (tries >= MAX_PENDING_TRIES) {
    console.error(`season-pass: UNPAID ${amount} (${why}) for ${playerId} after ${tries} tries`);
    out.lost++;
  } else if (await savePending(ctx, playerId, { currency: amount }, tries, why)) {
    if (economy) out.saved++;
    else out.economyOff++;
  } else out.lost++;
}

/** Gives items; what Takaro clearly refused is saved for a retry. Never throws. */
async function giveOrSave(ctx, playerId, items, tries, why, out) {
  if (items.length === 0) return;
  const res = await giveItems(ctx, playerId, items);
  out.given.push(...res.given);
  out.unclear += res.unclear;
  if (res.refused.length === 0) return;
  if (tries >= MAX_PENDING_TRIES) {
    console.error(`season-pass: UNPAID items (${why}) for ${playerId} after ${tries} tries: ${JSON.stringify(res.refused)}`);
    out.lost++;
  } else if (await savePending(ctx, playerId, { items: res.refused }, tries, why)) out.saved++;
  else out.lost++;
}

/**
 * Retries saved rewards. Deleting the row is the gate: only one delete can succeed, so two commands at
 * the same moment never deliver the same row twice. Saved currency waits while the economy is off.
 */
async function deliverPending(ctx, pog, rows, economy, out) {
  let handled = 0;
  for (const row of rows) {
    if (handled >= MAX_PENDING_PER_RUN) {
      out.left++;
      continue;
    }
    let saved = null;
    try {
      saved = JSON.parse(row.value);
    } catch {
      console.error(`season-pass: UNPAID unreadable saved reward ${row.key} for ${pog.playerId}: ${row.value}`);
    }
    const currency = int(saved?.currency, 0, 0, 1e9);
    if (currency > 0 && !economy) {
      out.economyOff++;
      continue;
    }
    try {
      await takaro.variable.variableControllerDelete(row.id);
    } catch (err) {
      if (wasRefused(err)) {
        console.log(`season-pass: saved reward ${row.key} already taken: ${errText(err)}`);
      } else {
        console.error(`season-pass: UNPAID? saved reward ${row.key} of ${pog.playerId} (${row.value}): the delete gave no clear answer, not delivered, check by hand: ${errText(err)}`);
        out.unclear++;
      }
      continue;
    }
    handled++;
    if (!saved) {
      out.lost++;
      continue;
    }
    const tries = int(saved.tries, 0, 0, 1000) + 1;
    const why = String(saved.why ?? 'a saved reward');
    if (currency > 0) await payOrSave(ctx, pog.playerId, currency, tries, why, economy, out);
    await giveOrSave(ctx, pog.playerId, cleanItems(saved.items), tries, why, out);
  }
}

/**
 * Claims the next tier of one track. The atomic counter is the gate and it is taken BEFORE anything is
 * paid: every caller gets its own number back, so a tier can never be paid twice. A claimed tier is
 * never handed back; what could surely not be delivered is saved for a retry instead.
 * Returns 'won' | 'empty' (tier without a reward) | 'stop'.
 */
async function claimNext(ctx, season, pog, track, reached, economy, out) {
  const key = `${CLAIM_PREFIX}${season.id}:${track}`;
  let tier;
  try {
    tier = (await increment(ctx, key, 1, pog.playerId, seasonExpiry(ctx, season))).value;
  } catch (err) {
    if (wasRefused(err)) {
      console.log(`season-pass: claim counter ${key} of ${pog.playerId} refused, nothing paid: ${errText(err)}`);
      out.retry++;
    } else {
      console.error(`season-pass: UNPAID? claim counter ${key} of ${pog.playerId} gave no clear answer, nothing paid, check by hand: ${errText(err)}`);
      out.unclear++;
    }
    return 'stop';
  }
  if (tier > reached) {
    // Only possible when another claim of this player ran at the same moment: give the number back.
    await increment(ctx, key, -1, pog.playerId).catch((err) =>
      console.error(`season-pass: UNPAID? could not give back tier ${tier} (${key}) of ${pog.playerId}, that tier will not pay: ${errText(err)}`),
    );
    return 'stop';
  }
  const reward = rewardFor(ctx.cfg, tier, track);
  if (!hasReward(reward)) return 'empty';
  const why = `${season.name} tier ${tier} ${track === 'p' ? 'premium' : 'free'}`;
  if (reward.currency > 0) await payOrSave(ctx, pog.playerId, reward.currency, 0, why, economy, out);
  await giveOrSave(ctx, pog.playerId, reward.items, 0, why, out);
  out.claimed.push(tier);
  console.log(`season-pass: ${pog.playerId} claimed ${why}`);
  return 'won';
}

/**
 * Claims every reward the player reached and did not claim yet (running season, plus the last ended
 * season while its claim window is open), at most MAX_CLAIMS_PER_RUN per command.
 */
export async function claimAll(ctx, state, pog) {
  const out = { claimed: [], currency: 0, given: [], saved: 0, lost: 0, unclear: 0, retry: 0, economyOff: 0, left: 0, locked: 0, seasons: 0 };
  const snap = await playerSnapshot(ctx, pog.playerId);
  const economy = await economyOn(ctx);
  await deliverPending(ctx, pog, snap.pending, economy, out);

  const seasons = [graceSeason(ctx, state), state.current].filter(Boolean);
  out.seasons = seasons.length;
  const premium = hasPremium(pog);
  let budget = MAX_CLAIMS_PER_RUN;
  for (const season of seasons) {
    const { reached, locked } = openRewards(ctx.cfg, season, snap, premium);
    out.locked += locked;
    for (const track of premium ? ['f', 'p'] : ['f']) {
      let claimed = snap.claimed.get(`${season.id}:${track}`) ?? 0;
      while (claimed < reached && budget > 0) {
        const status = await claimNext(ctx, season, pog, track, reached, economy, out);
        if (status === 'stop') break;
        claimed++;
        if (status === 'won') budget--;
      }
      if (budget <= 0) {
        for (let tier = claimed + 1; tier <= reached; tier++) {
          if (hasReward(rewardFor(ctx.cfg, tier, track))) out.left++;
        }
      }
    }
  }
  return out;
}

/**
 * One claim command per player at a time. The claim counters alone already stop double payouts; the
 * lock keeps two commands from stepping on each other's counters at all. Returns null when another
 * claim of this player is still running.
 */
export async function withClaimLock(ctx, playerId, work) {
  const lock = await increment(ctx, CLAIM_LOCK_KEY, 1, playerId, ctx.nowMs + CLAIM_LOCK_MS);
  if (lock.value !== 1) return null;
  try {
    return await work();
  } finally {
    await takaro.variable.variableControllerDelete(lock.row.id).catch((err) =>
      console.log(`season-pass: could not release the claim lock of ${playerId} (it expires by itself): ${errText(err)}`),
    );
  }
}

/** "350 coins, 2x Diamond" from a claim result. */
export function claimedText(out, currency) {
  const parts = [];
  if (out.currency > 0) parts.push(`${fmt(out.currency)} ${currency}`);
  const totals = new Map();
  for (const g of out.given) totals.set(g.label, (totals.get(g.label) ?? 0) + g.amount);
  for (const [label, amount] of totals) parts.push(`${amount}x ${label}`);
  return parts.join(', ');
}
