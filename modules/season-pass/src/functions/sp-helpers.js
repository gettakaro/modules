import { takaro, data, checkPermission } from '@takaro/helpers';

export const USE_PERMISSION = 'SEASON_PASS_USE';
export const PREMIUM_PERMISSION = 'SEASON_PASS_PREMIUM';
export const MULTIPLIER_PERMISSION = 'SEASON_PASS_XP_MULTIPLIER';
export const MANAGE_PERMISSION = 'SEASON_PASS_MANAGE';
// Our own payouts carry this reason, so other modules can tell them apart.
export const REWARD_REASON = 'Season pass';

// One row per installation: { current, ended: [seasons, oldest first], stopped, count, token }.
// A season carries what it pays (`rules`) and its claim window (`graceDays`), fixed when it starts.
export const SEASON_KEY = 'sp_season';
// One row per installation: { sid, start, rows: [[playerId, xp], ...] }, the best players of one season.
export const TOP_KEY = 'sp_top';
// One row per season with a very big reward table: that season's rules (see storeRules).
const RULES_PREFIX = 'sp_rules:';
export const TOP_SIZE = 25;
// Per player, per season (the season id is part of the key, so an old season never leaks into a new one).
// A domain holds a limited number of variables, so a player costs few rows: one XP counter and one
// claim counter per track per season; everything else is short-lived.
export const XP_PREFIX = 'sp_xp:';
// sp_claimed:<season>:<track> = how many tiers of that track the player claimed (tiers 1..value).
export const CLAIM_PREFIX = 'sp_claimed:';
export const DAY_PREFIX = 'sp_day:';
const LOGIN_PREFIX = 'sp_login:';
const PVP_PREFIX = 'sp_pvp:';
// Rewards that could not be paid or given: one row per failed delivery, kept until delivered (30 days at most).
export const PENDING_PREFIX = 'sp_pending:';
// Currency of claimed tiers that waits for the economy to be switched on: ONE counter row per player,
// season and track (key sp_owed:<seasonId>:<track>) that adds up, never one row per tier.
export const OWED_PREFIX = 'sp_owed:';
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
const MAX_PENDING_PER_RUN = 10;
// A run is cut off after 30 s. No new payout starts after this long, so a claimed reward is not cut off
// before it is paid; what is left waits for the next passclaim.
export const CLAIM_BUDGET_MS = 15000;
// Items of a tier that is already claimed are still given until this long; the rest is saved.
const GIVE_BUDGET_MS = 22000;
// Ended seasons whose claim window is still open (plus the last one, for the final standings).
const MAX_ENDED = 6;
// A reward table bigger than this is kept in its own row instead of inside the season state row.
const MAX_RULES_CHARS = 20000;
// Saved rewards do not wait forever: they would fill the domain's variable quota.
const PENDING_KEEP_MS = 30 * DAY_MS;
export const PAGE_LINES = 5;
// 7 Days to Die sends every chat line as a log line too (gettakaro/takaro#8099): text a player types must
// never count as a kill.
const CHAT_MARK = "Chat (from '";
// The same server echoes console commands into its log.
const COMMAND_MARK = "Executing command '";
// 7 Days to Die's PvP kill line, with or without the server log's timestamp prefix. Anchored at both ends.
export const DEFAULT_KILL_LOG_PATTERN =
  "^(?:\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d \\d+\\.\\d+ INF )?GMSG: Player '(?<victim>.+)' killed by '(?<killer>.+)'$";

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

/** True for a log line that is a chat line or a console command echo: text a player can choose. */
export function playerText(msg) {
  const text = String(msg ?? '');
  return text.includes(CHAT_MARK) || text.includes(COMMAND_MARK);
}

/** True when this game server is a 7 Days to Die server. */
export async function is7d2d(ctx) {
  try {
    const server = (await takaro.gameserver.gameServerControllerGetOne(ctx.gameServerId)).data.data;
    return server.type === 'SEVENDAYSTODIE' || server.game === '7d2d' || String(server.connectorName ?? '').includes('7d2d');
  } catch (err) {
    console.error(`season-pass: could not read the game server: ${errText(err)}`);
    return false;
  }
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

// ---- season rules --------------------------------------------------------------------------

const packItems = (items) => items.map((it) => [it.item, it.amount, it.quality]);
const unpackItems = (list) => cleanItems((Array.isArray(list) ? list : []).map((it) => ({ item: it?.[0], amount: it?.[1], quality: it?.[2] })));

/** What a season pays, as a small JSON value: copied into the season when it starts. */
function packRules(cfg) {
  const rules = {
    x: cfg.xpPerTier,
    n: cfg.tierCount,
    f: cfg.freeCurrency,
    p: cfg.premiumCurrency,
    c: [...cfg.custom].map(([tier, row]) => [tier, row.f.currency, packItems(row.f.items), row.p.currency, packItems(row.p.items)]),
  };
  return rules;
}

const rulesCache = new WeakMap();

/**
 * The tiers and rewards of one season: the copy taken when the season started, so a later change of
 * the settings never changes what an old season pays. A season without a copy follows the live settings.
 */
export function rulesOf(ctx, season) {
  const raw = season?.rules;
  if (!raw || typeof raw !== 'object') return ctx.cfg;
  let rules = rulesCache.get(raw);
  if (!rules) {
    const tierCount = int(raw.n, ctx.cfg.tierCount, 1, 100);
    const custom = new Map();
    for (const row of Array.isArray(raw.c) ? raw.c : []) {
      const tier = Math.floor(Number(row?.[0]));
      if (!Number.isInteger(tier) || tier < 1 || tier > tierCount || custom.has(tier)) continue;
      custom.set(tier, {
        f: { currency: int(row[1], 0, 0, 1e9), items: unpackItems(row[2]) },
        p: { currency: int(row[3], 0, 0, 1e9), items: unpackItems(row[4]) },
      });
    }
    rules = {
      xpPerTier: int(raw.x, ctx.cfg.xpPerTier, 1, 1e9),
      tierCount,
      freeCurrency: int(raw.f, 0, 0, 1e9),
      premiumCurrency: int(raw.p, 0, 0, 1e9),
      custom,
    };
    rulesCache.set(raw, rules);
  }
  return rules;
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
  const snap = { xp: new Map(), claimed: new Map(), dayXp: new Map(), pending: [], stuck: [], owed: [], owedBroken: [] };
  for (const row of await playerRows(ctx, playerId)) {
    const key = String(row.key);
    if (key.startsWith(XP_PREFIX)) snap.xp.set(key.slice(XP_PREFIX.length), Math.max(0, rowInt(row)));
    else if (key.startsWith(CLAIM_PREFIX)) snap.claimed.set(key.slice(CLAIM_PREFIX.length), Math.max(0, rowInt(row)));
    // A negative owed counter is a failed put-back: reported here, reset by the next claim.
    else if (key.startsWith(OWED_PREFIX)) rowInt(row) > 0 ? snap.owed.push(row) : rowInt(row) < 0 && snap.owedBroken.push(row);
    else if (key.startsWith(DAY_PREFIX)) snap.dayXp.set(key.slice(DAY_PREFIX.length), Math.max(0, rowInt(row)));
    // A row left "paying" by a cut-off run is for an admin, not a reward the player can still claim.
    else if (key.startsWith(PENDING_PREFIX)) (String(row.value).includes('"state":"paying"') ? snap.stuck : snap.pending).push(row);
  }
  return snap;
}

// ---- season state --------------------------------------------------------------------------

function cleanSeason(ctx, s) {
  if (!s || typeof s !== 'object') return null;
  if (typeof s.id !== 'string' || !s.id) return null;
  if (!Number.isFinite(Number(s.startMs)) || !Number.isFinite(Number(s.endMs))) return null;
  const season = {
    id: s.id,
    n: int(s.n, 1, 1, 1e9),
    name: oneLine(s.name) || 'Season',
    startMs: Number(s.startMs),
    endMs: Number(s.endMs),
    graceDays: int(s.graceDays, ctx.cfg.claimGraceDays, 0, 30),
  };
  if (s.rules && typeof s.rules === 'object') season.rules = s.rules;
  if (s.rulesRow === true) season.rulesRow = true;
  if (Number.isFinite(Number(s.endedMs))) season.endedMs = Number(s.endedMs);
  return season;
}

function parseTop(row) {
  const top = { row, sid: '', start: 0, rows: [] };
  if (!row) return top;
  try {
    const value = JSON.parse(row.value) || {};
    top.sid = typeof value.sid === 'string' ? value.sid : '';
    top.start = Number(value.start) || 0;
    for (const r of Array.isArray(value.rows) ? value.rows : []) {
      const xp = Math.floor(Number(r?.[1]));
      if (typeof r?.[0] === 'string' && Number.isFinite(xp) && xp > 0) top.rows.push([r[0], xp]);
    }
  } catch (err) {
    console.error(`season-pass: the leaderboard row is not readable, starting it again: ${errText(err)}`);
  }
  return top;
}

/**
 * { row, state }: state = { current, ended, previous, stopped, count }. A missing or broken row means
 * "no season yet". The same search also reads the leaderboard row (kept on ctx.top).
 */
export async function loadState(ctx) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [SEASON_KEY, TOP_KEY], gameServerId: [ctx.gameServerId], moduleId: [ctx.moduleId] },
  });
  const row = res.data.data.find((r) => r.key === SEASON_KEY && !r.playerId) ?? null;
  ctx.top = parseTop(res.data.data.find((r) => r.key === TOP_KEY && !r.playerId) ?? null);
  let value = {};
  if (row) {
    try {
      value = JSON.parse(row.value) || {};
    } catch (err) {
      console.error(`season-pass: the season row is not readable, treating it as "no season": ${errText(err)}`);
    }
  }
  const list = Array.isArray(value.ended) ? value.ended : [value.previous];
  let ended = list.map((s) => cleanSeason(ctx, s)).filter((s) => s && Number.isFinite(s.endedMs));
  const current = cleanSeason(ctx, value.current);
  const big = [...ended, current].filter((s) => s?.rulesRow);
  if (big.length > 0) {
    const rows = (
      await takaro.variable.variableControllerSearch({
        filters: { key: big.map((s) => `${RULES_PREFIX}${s.id}`), gameServerId: [ctx.gameServerId], moduleId: [ctx.moduleId] },
      })
    ).data.data;
    for (const s of big) {
      try {
        s.rules = JSON.parse(rows.find((r) => r.key === `${RULES_PREFIX}${s.id}`).value);
      } catch (err) {
        console.error(`season-pass: the reward table of ${s.name} (${RULES_PREFIX}${s.id}) is missing or not readable: ${errText(err)}`);
      }
    }
    // Without its own rules an ended season pays nothing: today's settings must never price old XP.
    ended = ended.filter((s) => !s.rulesRow || s.rules);
  }
  return {
    row,
    state: {
      current,
      ended,
      previous: ended[ended.length - 1] ?? null,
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
  const current = state.current ? await storeRules(ctx, state.current) : null;
  const ended = state.ended.map((s) => (s.rulesRow ? { ...s, rules: undefined } : s));
  const value = JSON.stringify({ current, ended, stopped: state.stopped, count: state.count, token });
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

/**
 * The season as it is stored. A very big reward table goes into its own row (keyed by season id, same
 * expiry as the season's other rows) so the state row stays small; the season then only points at it.
 */
async function storeRules(ctx, season) {
  if (season.rulesRow) return { ...season, rules: undefined };
  if (!season.rules || JSON.stringify(season.rules).length <= MAX_RULES_CHARS) return season;
  try {
    await takaro.variable.variableControllerCreate({
      key: `${RULES_PREFIX}${season.id}`,
      value: JSON.stringify(season.rules),
      gameServerId: ctx.gameServerId,
      moduleId: ctx.moduleId,
      expiresAt: new Date(seasonExpiry(season)).toISOString(),
    });
  } catch (err) {
    // 409 = this row is already there (an earlier try of the same write).
    if (httpStatus(err) !== 409) throw err;
  }
  return { ...season, rules: undefined, rulesRow: true };
}

function newSeason(ctx, n, days, ended) {
  const length = int(days, ctx.cfg.seasonLengthDays, 1, 365);
  const season = {
    id: `${n}-${ctx.nowMs.toString(36)}`,
    n,
    name: ctx.cfg.seasonName.replace(/\{n\}/g, String(n)),
    startMs: ctx.nowMs,
    endMs: ctx.nowMs + length * DAY_MS,
    // Fixed for the whole season: the row expiry and the claim window both follow this number. At most
    // 5 season lengths. And this season may end any moment (seasonend): when MAX_ENDED older windows
    // are open now, one more could only fit by closing an older one early, so it gets none instead.
    graceDays: openWindows(ctx, ended) >= MAX_ENDED ? 0 : Math.min(ctx.cfg.claimGraceDays, (MAX_ENDED - 1) * length),
  };
  season.rules = packRules(ctx.cfg);
  return season;
}

/** When the rewards of an ended season can no longer be claimed. Never later than its rows live. */
export function claimUntil(season) {
  return Math.min(season.endedMs, season.endMs) + season.graceDays * DAY_MS;
}

/** Ended seasons whose rewards can still be claimed, oldest first. */
export function graceSeasons(ctx, state) {
  return state.ended.filter((s) => ctx.nowMs < claimUntil(s));
}

/**
 * The ended seasons worth keeping: every one inside its claim window, and always the newest (for the
 * final standings). Ending a season early, or seasons shorter than the claim window, so never cuts off
 * an older season's claim window.
 */
/** How many ended seasons can still be claimed right now. */
function openWindows(ctx, ended) {
  return ended.filter((s) => ctx.nowMs < claimUntil(s)).length;
}

function keepEnded(ctx, ended) {
  const newest = ended[ended.length - 1];
  let open = ended.filter((s) => ctx.nowMs < claimUntil(s));
  if (open.length > MAX_ENDED) {
    // newSeason() never lets this happen; only state written by an older version can get here.
    const dropped = open.slice(0, open.length - MAX_ENDED);
    ctx.closedEarly = dropped.map((s) => s.name);
    console.error(`season-pass: more than ${MAX_ENDED} ended seasons are inside their claim window, closing the oldest early: ${ctx.closedEarly.join(', ')}`);
    open = open.slice(-MAX_ENDED);
  }
  // The newest ended season always stays, for the final standings.
  return newest && !open.includes(newest) ? [...open, newest] : open;
}

/** The line for a claim window that was closed early ('' when none). Shown to the admin and broadcast. */
export function closedEarlyNote(ctx) {
  const names = ctx.closedEarly ?? [];
  if (names.length === 0) return '';
  return `Note: the claim window of ${names.join(', ')} was closed early. Only ${MAX_ENDED} ended seasons can be open for claims at once.`;
}

/** Tells the players when a season change closed an older claim window early (also from the cron). */
export async function announceClosedEarly(ctx) {
  if (closedEarlyNote(ctx)) await broadcast(ctx, closedEarlyNote(ctx));
}

/** Starts a season. Returns the season, or null when another writer changed the state first. */
export async function startSeason(ctx, loaded, days) {
  const kept = keepEnded(ctx, loaded.state.ended);
  const season = newSeason(ctx, loaded.state.count + 1, days, kept);
  const won = await writeState(ctx, loaded, {
    current: season,
    ended: kept,
    stopped: false,
    count: season.n,
  });
  return won ? season : null;
}

/**
 * Ends the running season in ONE write: the season joins the ended list and, with `restart`, the next
 * one starts in the same write. Nothing is deleted: season rows are keyed by season id and expire by
 * themselves. Returns { ended, next } or null when another writer changed the state first.
 */
export async function endSeason(ctx, loaded, { restart, stopped }) {
  const ended = { ...loaded.state.current, endedMs: ctx.nowMs };
  const kept = keepEnded(ctx, [...loaded.state.ended, ended]);
  const next = restart ? newSeason(ctx, loaded.state.count + 1, undefined, kept) : null;
  const won = await writeState(ctx, loaded, {
    current: next,
    ended: kept,
    stopped: Boolean(stopped),
    count: next ? next.n : loaded.state.count,
  });
  return won ? { ended, next } : null;
}

/**
 * Season rows expire by themselves once the claim window is over: ending a season deletes nothing.
 * Every row of a season gets this same moment, whenever it is created, and the claim window
 * (claimUntil) always closes before it.
 */
function seasonExpiry(season) {
  return season.endMs + (season.graceDays + 2) * DAY_MS;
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
    `${season.name} has started! Play to earn XP and climb ${rulesOf(ctx, season).tierCount} reward tiers in ${days} day${days === 1 ? '' : 's'}. Type ${t.prefix}pass`,
  );
  if (season.graceDays === 0 && ctx.cfg.claimGraceDays > 0) {
    await broadcast(ctx, `${season.name} has no claim window after it ends: claim your rewards with ${t.prefix}passclaim before the season is over.`);
  }
}

/** `standings` = ranking() of the season, read BEFORE the season was ended (the next season reuses the board). */
export async function announceEnd(ctx, season, standings) {
  const t = await texts(ctx);
  const top = (standings ?? []).slice(0, 3);
  if (top.length === 0) {
    await broadcast(ctx, `${season.name} is over!`);
  } else {
    const names = await playerNames(top.map((r) => r.playerId));
    const rules = rulesOf(ctx, season);
    const list = top.map((r, i) => `${i + 1}. ${names.get(r.playerId) || 'Unknown'} (tier ${tierOf(rules, r.xp)})`).join(', ');
    await broadcast(ctx, `${season.name} is over! Top players: ${list}`);
  }
  const days = season.graceDays;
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
      xp = (await increment(ctx, `${XP_PREFIX}${season.id}`, granted, playerId, seasonExpiry(season))).value;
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

  const rules = rulesOf(ctx, season);
  const result = { granted, xp, tierBefore: 0, tierAfter: 0 };
  if (xp !== null) {
    result.tierBefore = tierOf(rules, xp - granted);
    result.tierAfter = tierOf(rules, xp);
    await touchBoard(ctx, season, playerId, xp);
  }
  if (result.tierAfter > result.tierBefore || capReached) {
    if (!pog) pog = await getPog(ctx, playerId).catch(() => null);
    const t = await texts(ctx);
    if (result.tierAfter > result.tierBefore) {
      await pmTo(ctx, pog?.gameId, `You reached tier ${result.tierAfter} of ${season.name}! Type ${t.prefix}passclaim to get your reward.`);
      const last = result.tierAfter === rules.tierCount;
      if (ctx.cfg.tierUpBroadcast === 'all' || (ctx.cfg.tierUpBroadcast === 'lastTier' && last)) {
        const name = await playerName(playerId);
        await broadcast(
          ctx,
          last ? `${name} completed all ${rules.tierCount} tiers of ${season.name}!` : `${name} reached tier ${result.tierAfter} of ${season.name}!`,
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
  const after = (await increment(ctx, key, -take, playerId, seasonExpiry(season))).value;
  if (after >= 0) {
    await touchBoard(ctx, season, playerId, after);
    return { change: -take, xp: after };
  }
  // Another removal ran at the same moment: put back what went below 0.
  const fixed = Math.max(0, (await increment(ctx, key, -after, playerId)).value);
  await touchBoard(ctx, season, playerId, fixed);
  return { change: -(take + after), xp: fixed };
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

/** True when this XP total has to be written to the board. A board that is a little behind is fine. */
function boardNeeds(top, season, rules, playerId, xp) {
  if (top.sid !== season.id) return xp > 0 && season.startMs >= top.start;
  const mine = top.rows.find((r) => r[0] === playerId);
  if (mine) {
    if (xp <= 0 || xp < mine[1]) return true;
    return xp - mine[1] >= Math.max(1, Math.floor(rules.xpPerTier / 10)) || tierOf(rules, xp) !== tierOf(rules, mine[1]);
  }
  if (xp <= 0) return false;
  return top.rows.length < TOP_SIZE || xp > top.rows[top.rows.length - 1][1];
}

async function loadTop(ctx) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [TOP_KEY], gameServerId: [ctx.gameServerId], moduleId: [ctx.moduleId] },
  });
  return parseTop(res.data.data.find((r) => !r.playerId) ?? null);
}

async function writeBoard(ctx, season, playerId, xp) {
  const rules = rulesOf(ctx, season);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!ctx.top) ctx.top = await loadTop(ctx);
    const top = ctx.top;
    if (!boardNeeds(top, season, rules, playerId, xp)) return;
    const rows = (top.sid === season.id ? top.rows : []).filter((r) => r[0] !== playerId);
    if (xp > 0) rows.push([playerId, xp]);
    rows.sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
    rows.length = Math.min(rows.length, TOP_SIZE);
    const value = JSON.stringify({ sid: season.id, start: season.startMs, rows });
    try {
      const res = top.row
        ? await takaro.variable.variableControllerUpdate(top.row.id, { value, version: top.row.version })
        : await takaro.variable.variableControllerCreate({ key: TOP_KEY, value, gameServerId: ctx.gameServerId, moduleId: ctx.moduleId });
      const row = res?.data?.data ?? { ...top.row, version: (top.row?.version ?? 0) + 1 };
      ctx.top = { row, sid: season.id, start: season.startMs, rows };
      return;
    } catch (err) {
      if (httpStatus(err) !== 409) throw err;
      // Another run wrote the board first: read it again and try once more.
      ctx.top = null;
    }
  }
}

/**
 * Keeps the small leaderboard row up to date. The XP itself is already stored (atomic counter): this
 * only mirrors it, so a failure here is logged and never loses XP. Writes of one run go one by one.
 */
function touchBoard(ctx, season, playerId, xp) {
  ctx.boardChain = (ctx.boardChain ?? Promise.resolve())
    .then(() => writeBoard(ctx, season, playerId, xp))
    .catch((err) => console.log(`season-pass: leaderboard not updated for ${playerId}: ${errText(err)}`));
  return ctx.boardChain;
}

/**
 * [{ playerId, xp }] of one season, best first: the board's players (at most TOP_SIZE) with their exact
 * XP. Two searches at most, however many players the season has. Empty when the board belongs to
 * another season.
 */
export async function ranking(ctx, season) {
  const top = ctx.top ?? (ctx.top = await loadTop(ctx));
  if (top.sid !== season.id || top.rows.length === 0) return [];
  const xp = new Map(top.rows);
  try {
    const res = await takaro.variable.variableControllerSearch({
      filters: {
        key: [`${XP_PREFIX}${season.id}`],
        playerId: top.rows.map((r) => r[0]),
        gameServerId: [ctx.gameServerId],
        moduleId: [ctx.moduleId],
      },
      limit: PAGE_SIZE,
    });
    for (const row of res.data.data) if (row.playerId && xp.has(row.playerId)) xp.set(row.playerId, Math.max(0, rowInt(row)));
  } catch (err) {
    console.log(`season-pass: showing the stored leaderboard, the exact XP could not be read: ${errText(err)}`);
  }
  return [...xp]
    .filter(([, value]) => value > 0)
    .map(([playerId, value]) => ({ playerId, xp: value }))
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
    // Slow gives must not run into the 30 s cut-off: what is left is saved, not dropped.
    if (Date.now() - ctx.nowMs > GIVE_BUDGET_MS) {
      out.refused.push(it);
      console.error(`season-pass: no time left to give ${it.amount}x ${it.item} to ${playerId}, saved for a retry`);
      continue;
    }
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
 * passclaim. It waits at most PENDING_KEEP_MS. Returns false when it could not be saved.
 */
async function savePending(ctx, playerId, part, why) {
  try {
    await takaro.variable.variableControllerCreate({
      key: `${PENDING_PREFIX}${ctx.nowMs}-${Math.random().toString(36).slice(2, 10)}`,
      value: JSON.stringify({ ...part, tries: 0, why }),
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

/** True once no new payout should start in this run (see CLAIM_BUDGET_MS). */
function outOfTime(ctx) {
  return Date.now() - ctx.nowMs > CLAIM_BUDGET_MS;
}

/**
 * Retries saved rewards. The gate is a compare-and-swap that marks the row "paying": only one command
 * can win it, so a row is never delivered twice. The row is deleted only AFTER it was delivered, and a
 * part Takaro refused goes back into the same row (same expiry, any number of retries). A run that is
 * cut off in between leaves the row marked "paying": it is then reported, never paid a second time and
 * never lost without a trace. Saved currency waits while the economy is off.
 */
async function deliverPending(ctx, pog, rows, economy, out) {
  let handled = 0;
  for (const row of rows) {
    let saved = null;
    try {
      saved = JSON.parse(row.value);
    } catch {
      saved = null;
    }
    if (!saved || typeof saved !== 'object') {
      console.error(`season-pass: UNPAID unreadable saved reward ${row.key} for ${pog.playerId}: ${row.value}`);
      out.lost++;
      continue;
    }
    if (saved.state === 'paying') {
      console.error(`season-pass: UNPAID? saved reward ${row.key} of ${pog.playerId} (${row.value}) was being delivered when a run stopped: check by hand, then delete the variable`);
      out.unclear++;
      continue;
    }
    const currency = int(saved.currency, 0, 0, 1e9);
    if (currency > 0 && !economy) {
      out.economyOff++;
      continue;
    }
    if (handled >= MAX_PENDING_PER_RUN || outOfTime(ctx)) {
      out.left++;
      continue;
    }
    // An update without expiresAt would clear it: the row keeps the expiry it was saved with.
    const keep = row.expiresAt ? { expiresAt: row.expiresAt } : {};
    let marked;
    try {
      marked = await takaro.variable.variableControllerUpdate(row.id, {
        value: JSON.stringify({ ...saved, state: 'paying', at: ctx.nowMs }),
        version: row.version,
        ...keep,
      });
    } catch (err) {
      if ([404, 409].includes(httpStatus(err))) {
        console.log(`season-pass: saved reward ${row.key} already taken: ${errText(err)}`);
      } else if (wasRefused(err)) {
        console.error(`season-pass: saved reward ${row.key} of ${pog.playerId} could not be taken, it stays saved: ${errText(err)}`);
        out.retry++;
      } else {
        console.error(`season-pass: UNPAID? saved reward ${row.key} of ${pog.playerId} (${row.value}): no clear answer, not delivered now, check by hand: ${errText(err)}`);
        out.unclear++;
      }
      continue;
    }
    handled++;
    const why = String(saved.why ?? 'a saved reward');
    console.log(`season-pass: delivering saved reward ${row.key} (${why}) to ${pog.playerId}`);
    let rest = null;
    if (currency > 0) {
      const paid = await payCurrency(ctx, pog.playerId, currency, why);
      if (paid === 'paid') out.currency += currency;
      else if (paid === 'unclear') out.unclear++;
      else rest = { currency };
    } else {
      const res = await giveItems(ctx, pog.playerId, cleanItems(saved.items));
      out.given.push(...res.given);
      out.unclear += res.unclear;
      if (res.refused.length > 0) rest = { items: res.refused };
    }
    try {
      if (rest) {
        await takaro.variable.variableControllerUpdate(row.id, {
          value: JSON.stringify({ ...rest, tries: int(saved.tries, 0, 0, 1e6) + 1, why }),
          version: marked?.data?.data?.version ?? row.version + 1,
          ...keep,
        });
        out.saved++;
      } else {
        await takaro.variable.variableControllerDelete(row.id);
      }
    } catch (err) {
      // The row stays marked "paying": the next passclaim reports it instead of paying again.
      console.error(`season-pass: saved reward ${row.key} of ${pog.playerId} could not be ${rest ? `put back (UNPAID ${JSON.stringify(rest)})` : 'removed (it WAS delivered)'}: ${errText(err)}`);
      if (rest) out.unclear++;
    }
  }
}

/**
 * Economy off: adds the currency of a claimed tier to the player's owed row of this season and track.
 * The row is an atomic counter that adds up and lives as long as the season's other rows (2 days past
 * its claim window). Returns 'saved', 'unclear' (may be saved: never saved again) or 'refused'.
 */
async function oweCurrency(ctx, season, playerId, track, amount, why, out) {
  const key = `${OWED_PREFIX}${season.id}:${track}`;
  let res;
  try {
    res = await increment(ctx, key, amount, playerId, seasonExpiry(season));
  } catch (err) {
    if (wasRefused(err)) {
      console.error(`season-pass: economy off, ${amount} of ${why} could not be saved for ${playerId}: ${errText(err)}`);
      return 'refused';
    }
    console.error(`season-pass: UNPAID? ${amount} of ${why} for ${playerId}: saving it gave no clear answer, check ${key} by hand: ${errText(err)}`);
    out.unclear++;
    return 'unclear';
  }
  if (res.value < amount) {
    // The counter was below 0 (a failed put-back): it must not eat this amount.
    console.error(`season-pass: ${key} of ${playerId} was at ${res.value - amount}, reset so it holds ${amount}`);
    await increment(ctx, key, amount - res.value, playerId).catch((err) =>
      console.error(`season-pass: UNPAID? ${key} of ${playerId} could not be reset, ${amount - res.value} of ${why} missing: ${errText(err)}`),
    );
  }
  out.owed += amount;
  out.owedUntil = Math.min(out.owedUntil, Date.parse(res.row.expiresAt) || seasonExpiry(season));
  console.log(`season-pass: economy off, ${amount} of ${why} saved for ${playerId}`);
  return 'saved';
}

/** Puts a taken amount back on an owed counter. true only when it surely worked. */
async function putBackOwed(ctx, row, amount, playerId, expiry, out) {
  try {
    await increment(ctx, row.key, amount, playerId, expiry);
    return true;
  } catch (err) {
    if (wasRefused(err)) {
      console.error(`season-pass: UNPAID ${amount} of ${row.key} for ${playerId}: taken off the counter, not paid, putting it back was refused: ${errText(err)}`);
      out.lost++;
    } else {
      console.error(`season-pass: UNPAID? ${amount} of ${row.key} for ${playerId}: putting it back gave no clear answer. Check the value of ${row.key} before paying by hand: ${errText(err)}`);
      out.unclear++;
    }
    return false;
  }
}

/**
 * Pays owed currency once the economy is on. The whole amount is taken off the counter (atomic, so two
 * commands cannot both take it) and moved into a saved-reward row marked "paying" before anything is
 * paid. That row is removed after the payment; a run cut off in between leaves it behind, where
 * deliverPending reports it (UNPAID?) instead of the amount vanishing. A refused payment turns the
 * row into a normal saved reward.
 */
async function payOwed(ctx, pog, snap, economy, out) {
  for (const row of snap.owedBroken) {
    const value = rowInt(row);
    console.error(`season-pass: ${row.key} of ${pog.playerId} is at ${value} (a put-back failed earlier), resetting it to 0`);
    await increment(ctx, row.key, -value, pog.playerId).catch((err) => console.error(`season-pass: ${row.key} could not be reset: ${errText(err)}`));
  }
  for (const row of snap.owed) {
    const amount = rowInt(row);
    const expiry = Date.parse(row.expiresAt) || ctx.nowMs + PENDING_KEEP_MS;
    if (!economy) {
      out.owed += amount;
      out.owedUntil = Math.min(out.owedUntil, expiry);
      continue;
    }
    if (outOfTime(ctx)) {
      out.left++;
      continue;
    }
    console.log(`season-pass: taking ${amount} of ${row.key} to pay ${pog.playerId}`);
    let left;
    try {
      left = (await increment(ctx, row.key, -amount, pog.playerId, expiry)).value;
    } catch (err) {
      if (wasRefused(err)) out.retry++;
      else {
        console.error(`season-pass: UNPAID? ${amount} of ${row.key} for ${pog.playerId}: taking it gave no clear answer, not paid. Check the value of ${row.key} before paying by hand: ${errText(err)}`);
        out.unclear++;
      }
      continue;
    }
    if (left < 0) {
      // Another command took it at the same moment.
      if (await putBackOwed(ctx, row, amount, pog.playerId, expiry, out)) out.retry++;
      continue;
    }
    const why = `saved currency ${row.key}`;
    const key = `${PENDING_PREFIX}${ctx.nowMs}-${Math.random().toString(36).slice(2, 10)}`;
    const expiresAt = new Date(expiry).toISOString();
    let mark;
    try {
      mark = (
        await takaro.variable.variableControllerCreate({
          key,
          value: JSON.stringify({ currency: amount, tries: 0, why, state: 'paying', at: ctx.nowMs }),
          gameServerId: ctx.gameServerId,
          moduleId: ctx.moduleId,
          playerId: pog.playerId,
          expiresAt,
        })
      ).data.data;
    } catch (err) {
      if (wasRefused(err)) {
        // Nothing marked, nothing paid: back on the counter for the next try.
        if (await putBackOwed(ctx, row, amount, pog.playerId, expiry, out)) out.retry++;
      } else {
        console.error(`season-pass: UNPAID? ${amount} of ${row.key} for ${pog.playerId}: taken off the counter, marking it gave no clear answer, not paid. Look for ${key}: ${errText(err)}`);
        out.unclear++;
      }
      continue;
    }
    const paid = await payCurrency(ctx, pog.playerId, amount, why);
    try {
      if (paid === 'paid') {
        out.currency += amount;
        await takaro.variable.variableControllerDelete(mark.id);
        console.log(`season-pass: paid ${amount} of ${row.key} to ${pog.playerId}`);
      } else if (paid === 'unclear') {
        // The row stays "paying": reported with every claim until an admin checked it.
        out.unclear++;
      } else {
        await takaro.variable.variableControllerUpdate(mark.id, {
          value: JSON.stringify({ currency: amount, tries: 1, why }),
          version: mark.version,
          expiresAt,
        });
        out.saved++;
      }
    } catch (err) {
      console.error(`season-pass: ${key} of ${pog.playerId} could not be ${paid === 'paid' ? 'removed (it WAS paid)' : `turned into a saved reward (UNPAID ${amount})`}: ${errText(err)}`);
      if (paid !== 'paid') out.unclear++;
    }
  }
}

/** How many tiers from `from` to `to` have a reward on this track. */
function countRewards(rules, track, from, to) {
  let n = 0;
  for (let tier = from; tier <= to; tier++) if (hasReward(rewardFor(rules, tier, track))) n++;
  return n;
}

/**
 * Claims the open tiers of one track of one season, in order. The atomic counter is the gate and it is
 * taken BEFORE anything is paid, straight to the next tier that has a reward (tiers without one cost
 * no call). The counter must land exactly on that tier: then no other claim touched it and the tier is
 * ours alone. A claimed tier is never handed back; what could surely not be delivered is saved for a
 * retry. Nothing new starts once the time budget or the per-command limit is used up. While the
 * economy is off the tier is still claimed and its items given; its currency is added to the player's
 * owed row (oweCurrency).
 */
async function claimTrack(ctx, season, rules, pog, track, reached, claimedBefore, economy, budget, out) {
  const key = `${CLAIM_PREFIX}${season.id}:${track}`;
  let claimed = claimedBefore;
  for (;;) {
    let tier = claimed + 1;
    while (tier <= reached && !hasReward(rewardFor(rules, tier, track))) tier++;
    if (tier > reached) return;
    const reward = rewardFor(rules, tier, track);
    if (budget.left <= 0 || outOfTime(ctx)) {
      out.left += countRewards(rules, track, tier, reached);
      return;
    }
    const step = tier - claimed;
    let value;
    try {
      value = (await increment(ctx, key, step, pog.playerId, seasonExpiry(season))).value;
    } catch (err) {
      if (wasRefused(err)) {
        console.log(`season-pass: claim counter ${key} of ${pog.playerId} refused, nothing paid: ${errText(err)}`);
        out.retry++;
      } else {
        console.error(`season-pass: UNPAID? claim counter ${key} of ${pog.playerId} gave no clear answer, nothing paid, check by hand: ${errText(err)}`);
        out.unclear++;
      }
      return;
    }
    if (value !== tier) {
      // Only possible when another claim of this player ran at the same moment: undo our own step.
      await increment(ctx, key, -step, pog.playerId).catch((err) =>
        console.error(`season-pass: UNPAID? could not give back ${step} tier(s) on ${key} of ${pog.playerId} (counter at ${value}), they will not pay: ${errText(err)}`),
      );
      out.retry++;
      return;
    }
    claimed = tier;
    budget.left--;
    const why = `${season.name} tier ${tier} ${track === 'p' ? 'premium' : 'free'}`;
    // Logged before paying: a "paying" line without its "claimed" line is a run that was cut off.
    console.log(`season-pass: paying ${why} to ${pog.playerId}`);
    if (reward.currency > 0 && !economy) {
      const owed = await oweCurrency(ctx, season, pog.playerId, track, reward.currency, why, out);
      if (owed === 'refused' && !(await savePending(ctx, pog.playerId, { currency: reward.currency }, why))) {
        // Nothing could be saved: hand the tier back so the currency is not lost, and stop this track.
        try {
          await increment(ctx, key, -1, pog.playerId);
          console.error(`season-pass: ${why} handed back to ${pog.playerId}: its currency could not be saved while the economy is off`);
          budget.left++;
          out.notSaved++;
          return;
        } catch (err) {
          console.error(`season-pass: UNPAID ${reward.currency} for ${pog.playerId}, season ${season.name} (${season.id}), tier ${tier} ${track === 'p' ? 'premium' : 'free'}: not saved and the tier could not be handed back: ${errText(err)}`);
          out.lost++;
        }
      } else if (owed === 'refused') out.saved++;
    } else if (reward.currency > 0) {
      const paid = await payCurrency(ctx, pog.playerId, reward.currency, why);
      if (paid === 'paid') out.currency += reward.currency;
      else if (paid === 'unclear') out.unclear++;
      else if (await savePending(ctx, pog.playerId, { currency: reward.currency }, why)) out.saved++;
      else out.lost++;
    }
    if (reward.items.length > 0) {
      const res = await giveItems(ctx, pog.playerId, reward.items);
      out.given.push(...res.given);
      out.unclear += res.unclear;
      if (res.refused.length > 0) {
        if (await savePending(ctx, pog.playerId, { items: res.refused }, why)) out.saved++;
        else out.lost++;
      }
    }
    out.claimed.push(tier);
    console.log(`season-pass: ${pog.playerId} claimed ${why}`);
  }
}

/**
 * Claims every reward the player reached and did not claim yet: ended seasons whose claim window is
 * open (oldest first), then the running season. At most MAX_CLAIMS_PER_RUN per command.
 */
export async function claimAll(ctx, state, pog) {
  const out = { claimed: [], currency: 0, given: [], saved: 0, lost: 0, unclear: 0, retry: 0, economyOff: 0, owed: 0, owedUntil: Infinity, notSaved: 0, left: 0, locked: 0, seasons: 0 };
  const snap = await playerSnapshot(ctx, pog.playerId);
  const economy = await economyOn(ctx);
  await deliverPending(ctx, pog, [...snap.stuck, ...snap.pending], economy, out);
  await payOwed(ctx, pog, snap, economy, out);

  const seasons = [...graceSeasons(ctx, state), state.current].filter(Boolean);
  out.seasons = seasons.length;
  const premium = hasPremium(pog);
  const budget = { left: MAX_CLAIMS_PER_RUN };
  for (const season of seasons) {
    const rules = rulesOf(ctx, season);
    const { reached, locked } = openRewards(rules, season, snap, premium);
    out.locked += locked;
    for (const track of premium ? ['f', 'p'] : ['f']) {
      await claimTrack(ctx, season, rules, pog, track, reached, snap.claimed.get(`${season.id}:${track}`) ?? 0, economy, budget, out);
    }
  }
  return out;
}

/**
 * One claim command per player at a time. The lock outlives a run (a run is cut off after 30 s), so
 * claims of one player never overlap; the claim counter is the second guard, for two commands at once. Returns null when another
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
