import { takaro, data } from '@takaro/helpers';

export const STATS = ['kills', 'pvpKills', 'deaths', 'playtimeMinutes', 'daysPlayed', 'votes', 'currencyEarned'];
export const MANAGE_PERMISSION = 'ACHIEVEMENTS_MANAGE';
// Our own payouts carry this reason, so the currency-added hook never counts them as earned.
export const REWARD_REASON = 'Achievement reward';

export const STAT_PREFIX = 'ach_stat:';
export const UNLOCK_PREFIX = 'ach_unlock:';
export const DUE_PREFIX = 'ach_due:';
export const OWED_KEY = 'ach_owed';
export const POINTS_KEY = 'ach_points';
export const LASTDAY_KEY = 'ach_lastday';
const DAY_PREFIX = 'ach_day:';
const VOTE_PREFIX = 'ach_vote:';
const PVP_PREFIX = 'ach_pvp:';
const TICK_PREFIX = 'ach_tick:';
const LASTTICK_KEY = 'ach_lasttick';

const PAGE_SIZE = 100;
const MAX_STAT = 1e15;
const TICK_SLOT_MIN = 5;
// Longer gaps between two cron runs mean the server or Takaro was down: never count more than this.
const MAX_TICK_CREDIT_MIN = 15;
const HEAL_QUIET_MS = 2 * 60000;
const MAX_DUE_TRIES = 10;

// ---- small utils ---------------------------------------------------------------------------

export function int(value, fallback, min, max) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function oneLine(text) {
  return String(text ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

export function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString('en-US');
}

export function formatMinutes(total) {
  const t = Math.max(0, Math.floor(total));
  const h = Math.floor(t / 60);
  const m = t % 60;
  if (h && m) return `${fmt(h)}h ${m}m`;
  return h ? `${fmt(h)}h` : `${m}m`;
}

export function splitList(text) {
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

function errText(err) {
  return err?.response?.data?.meta?.error?.message ?? err?.message ?? String(err);
}

// ---- context -------------------------------------------------------------------------------

/** Per-run context: ids, cleaned config, cached settings. */
export function createContext(d = data) {
  return {
    gameServerId: d.gameServerId,
    moduleId: d.module.moduleId,
    cfg: normalizeConfig(d.module.userConfig || {}),
    nowMs: Date.now(),
    settings: {},
    // Due rows saved in this run: the tick does not try them again right away.
    savedDue: new Set(),
  };
}

export async function getSetting(ctx, key, fallback) {
  if (!(key in ctx.settings)) {
    try {
      const res = await takaro.settings.settingsControllerGetOne(key, ctx.gameServerId);
      const value = res.data.data.value;
      ctx.settings[key] = value === undefined || value === null || value === '' ? fallback : value;
    } catch (err) {
      console.error(`achievements: could not read setting ${key}: ${errText(err)}`);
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

/** Valid achievements only; first one wins on a duplicate id. */
export function normalizeConfig(raw) {
  const achievements = [];
  const seen = new Set();
  for (const a of Array.isArray(raw.achievements) ? raw.achievements : []) {
    if (!a || typeof a !== 'object') continue;
    const id = String(a.id ?? '').trim();
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id) || seen.has(id)) {
      if (seen.has(id)) console.log(`achievements: skipping a second achievement with id ${id}`);
      continue;
    }
    if (!STATS.includes(a.stat)) continue;
    const threshold = int(a.threshold, 0, 0, 1e9);
    if (threshold < 1) continue;
    seen.add(id);
    const items = [];
    for (const r of Array.isArray(a.rewardItems) ? a.rewardItems : []) {
      if (!r || !r.item) continue;
      items.push({ item: String(r.item), amount: int(r.amount, 1, 1, 100000), quality: r.quality ? String(r.quality) : '' });
    }
    achievements.push({
      id,
      name: oneLine(a.name) || id,
      stat: a.stat,
      threshold,
      points: int(a.points ?? 10, 10, 0, 1e6),
      rewardCurrency: int(a.rewardCurrency, 0, 0, 1e9),
      rewardItems: items,
      roleId: a.roleId ? String(a.roleId) : '',
      title: oneLine(a.title).slice(0, 30),
    });
  }
  return {
    achievements,
    killEntityFilter: splitList(raw.killEntityFilter),
    pvpRepeatCooldownMinutes: int(raw.pvpRepeatCooldownMinutes ?? 30, 30, 0, 10080),
    earnedSources: Array.isArray(raw.earnedSources) ? raw.earnedSources.map(String) : ['module', 'reward'],
    broadcastUnlocks: raw.broadcastUnlocks ?? true,
    leaderboardSize: int(raw.leaderboardSize ?? 10, 10, 1, 20),
    roleScope: raw.roleScope === 'global' ? 'global' : 'gameserver',
  };
}

// ---- variables -----------------------------------------------------------------------------

async function increment(ctx, key, amount, playerId, ttlMs) {
  const body = { key, amount, gameServerId: ctx.gameServerId, moduleId: ctx.moduleId };
  if (playerId) body.playerId = playerId;
  if (ttlMs) body.expiresAt = new Date(ctx.nowMs + ttlMs).toISOString();
  const res = await takaro.variable.variableControllerIncrement(body);
  return { row: res.data.data, value: Number(res.data.data.value) };
}

/** Atomic once-gate: of every caller only the one that sees 1 wins. */
async function gate(ctx, key, playerId, ttlMs) {
  return (await increment(ctx, key, 1, playerId, ttlMs)).value === 1;
}

/**
 * Runs `work` only for the winner of a once-gate. When Takaro clearly refused the work (nothing
 * happened) the gate is given back, so the next event or tick tries again.
 */
async function onceGated(ctx, key, playerId, ttlMs, work) {
  const { row, value } = await increment(ctx, key, 1, playerId, ttlMs);
  if (value !== 1) return false;
  try {
    await work();
  } catch (err) {
    if (wasRefused(err)) {
      // Delete, not -1: a racing loser may have pushed it to 2, and -1 would block it for good.
      await takaro.variable.variableControllerDelete(row.id).catch((e) =>
        console.error(`achievements: could not give back gate ${key} for ${playerId}: ${errText(e)}`),
      );
    } else {
      // The add may have landed: keep the gate, so it is never counted twice.
      console.error(`achievements: ${key} for ${playerId} gave no clear answer, not retried: ${errText(err)}`);
    }
    throw err;
  }
  return true;
}

/** Every row this installation keeps for one player. */
export async function playerRows(ctx, playerId) {
  const rows = [];
  for (let page = 0; page < 50; page++) {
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

/** Every row with one of `keys` of this installation (all players). */
export async function rowsWithKey(ctx, keys) {
  const rows = [];
  for (let page = 0; page < 1000; page++) {
    const res = await takaro.variable.variableControllerSearch({
      filters: { key: Array.isArray(keys) ? keys : [keys], gameServerId: [ctx.gameServerId], moduleId: [ctx.moduleId] },
      limit: PAGE_SIZE,
      page,
    });
    rows.push(...res.data.data);
    if (res.data.data.length < PAGE_SIZE) break;
  }
  return rows;
}

function rowInt(row) {
  const n = Math.floor(Number(row?.value));
  return Number.isFinite(n) ? n : 0;
}

/** { stats, unlocked:Set, owed, points, pointsRow, lastDay, due:[rows] } from a player's rows. */
export function parseRows(rows) {
  const stats = Object.fromEntries(STATS.map((s) => [s, 0]));
  const unlocked = new Set();
  const due = [];
  let owed = 0;
  let pointsRow = null;
  let latestUnlockMs = 0;
  let lastDay = '';
  for (const row of rows) {
    const key = String(row.key);
    if (key.startsWith(STAT_PREFIX)) {
      const stat = key.slice(STAT_PREFIX.length);
      if (stat in stats) stats[stat] = rowInt(row);
    } else if (key.startsWith(UNLOCK_PREFIX)) {
      if (rowInt(row) >= 1) unlocked.add(key.slice(UNLOCK_PREFIX.length));
      latestUnlockMs = Math.max(latestUnlockMs, Date.parse(row.updatedAt ?? row.createdAt ?? '') || 0);
    } else if (key.startsWith(DUE_PREFIX)) {
      due.push(row);
    } else if (key === POINTS_KEY) {
      pointsRow = row;
    } else if (key === OWED_KEY) {
      owed = Math.max(0, rowInt(row));
    } else if (key === LASTDAY_KEY) {
      lastDay = String(row.value);
    }
  }
  return { stats, unlocked, owed, points: pointsRow ? rowInt(pointsRow) : 0, pointsRow, lastDay, due, latestUnlockMs };
}

/** True when the config has an achievement on this stat (opt-in stats are only counted then). */
export function statInUse(cfg, stat) {
  return cfg.achievements.some((a) => a.stat === stat);
}

/**
 * Money moved between players never counts as earned. Takaro marks some transfers with source
 * 'transfer'; economyUtils' transfer sends reason 'Player transfer' with no source.
 */
export function isTransfer(eventData) {
  return eventData?.source === 'transfer' || /\btransfer\b/i.test(String(eventData?.reason ?? ''));
}

/** Points of the unlocked achievements still in the config. */
export function pointsOf(cfg, unlocked) {
  return cfg.achievements.reduce((sum, a) => sum + (unlocked.has(a.id) ? a.points : 0), 0);
}

/**
 * Leaderboard rows { playerId, points } for every player with points, best first. One points row per
 * player keeps this cheap on big servers; the tick repairs a row that drifted (config change, failed add).
 */
export async function ranking(ctx) {
  return (await rowsWithKey(ctx, POINTS_KEY))
    .filter((row) => row.playerId && rowInt(row) > 0)
    .map((row) => ({ playerId: row.playerId, points: rowInt(row) }))
    .sort((x, y) => y.points - x.points || (x.playerId < y.playerId ? -1 : 1));
}

/** Map playerId -> Set of unlocked ids, for a few players (leaderboard titles). */
export async function unlocksOf(ctx, playerIds) {
  const out = new Map(playerIds.map((id) => [id, new Set()]));
  const keys = ctx.cfg.achievements.map((a) => `${UNLOCK_PREFIX}${a.id}`);
  for (let i = 0; i < keys.length && playerIds.length; i += 50) {
    for (let page = 0; page < 50; page++) {
      const res = await takaro.variable.variableControllerSearch({
        filters: { key: keys.slice(i, i + 50), gameServerId: [ctx.gameServerId], moduleId: [ctx.moduleId], playerId: playerIds },
        limit: PAGE_SIZE,
        page,
      });
      for (const row of res.data.data) {
        if (rowInt(row) >= 1 && out.has(row.playerId)) out.get(row.playerId).add(String(row.key).slice(UNLOCK_PREFIX.length));
      }
      if (res.data.data.length < PAGE_SIZE) break;
    }
  }
  return out;
}

/**
 * Moves the points row to what the unlocks are worth now, when it drifted (config change, failed add).
 * Skipped while an unlock is fresh: its handler may still be adding the points.
 */
export async function healPoints(ctx, playerId, parsed) {
  if (ctx.nowMs - parsed.latestUnlockMs < HEAL_QUIET_MS) return;
  const delta = pointsOf(ctx.cfg, parsed.unlocked) - parsed.points;
  if (delta === 0) return;
  await increment(ctx, POINTS_KEY, delta, playerId);
}

/** Best title: the unlocked achievement with a title and the most points (later in the list wins a tie). */
export function titleOf(cfg, unlocked) {
  let best = null;
  for (const a of cfg.achievements) {
    if (!a.title || !unlocked.has(a.id)) continue;
    if (!best || a.points >= best.points) best = a;
  }
  return best ? best.title : '';
}

// ---- players + messages --------------------------------------------------------------------

export async function getPog(ctx, playerId) {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(ctx.gameServerId, playerId);
  return res.data.data;
}

export async function playerName(playerId) {
  try {
    const res = await takaro.player.playerControllerGetOne(playerId);
    return res.data.data.name || 'Unknown';
  } catch {
    return 'Unknown';
  }
}

export async function pmTo(ctx, gameId, message) {
  if (!gameId) return;
  try {
    await takaro.gameserver.gameServerControllerSendMessage(ctx.gameServerId, {
      message: oneLine(message),
      opts: { recipient: { gameId } },
    });
  } catch (err) {
    console.log(`achievements: PM failed: ${errText(err)}`);
  }
}

export async function broadcast(ctx, message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(ctx.gameServerId, { message: oneLine(message) });
  } catch (err) {
    console.log(`achievements: broadcast failed: ${errText(err)}`);
  }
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

// ---- stats ---------------------------------------------------------------------------------

/**
 * Adds `amount` to a stat (atomic) and unlocks every achievement this add crossed. Increments are
 * atomic, so exactly one add crosses each threshold; the unlock gate still guards the payout.
 */
export async function addStat(ctx, playerId, stat, amount, opts = {}) {
  const add = Math.trunc(Number(amount));
  if (!playerId || !Number.isFinite(add) || add === 0 || Math.abs(add) > MAX_STAT) return [];
  const { value } = await increment(ctx, `${STAT_PREFIX}${stat}`, add, playerId);
  // A take-back (net currency earned) never unlocks anything.
  if (add < 0) return [];
  const crossed = ctx.cfg.achievements.filter((a) => a.stat === stat && a.threshold <= value && a.threshold > value - add);
  const results = [];
  for (const a of crossed) results.push(await unlock(ctx, playerId, a, opts.pog));
  return results;
}

/** Unlocks everything the player reached but does not have yet (new thresholds, missed crossings). */
export async function sweep(ctx, playerId, parsed, pog) {
  const results = [];
  for (const a of ctx.cfg.achievements) {
    if (parsed.unlocked.has(a.id)) continue;
    if ((parsed.stats[a.stat] ?? 0) < a.threshold) continue;
    results.push(await unlock(ctx, playerId, a, pog));
  }
  return results;
}

// ---- unlock + rewards ----------------------------------------------------------------------

/**
 * Unlocks one achievement for one player and pays its reward exactly once.
 * The atomic unlock gate is taken BEFORE anything is paid: a racing event or cron run that loses
 * the gate pays nothing. Returns 'won' | 'already' | 'unclear'.
 */
export async function unlock(ctx, playerId, a, pog) {
  let won;
  try {
    won = await gate(ctx, `${UNLOCK_PREFIX}${a.id}`, playerId);
  } catch (err) {
    if (wasRefused(err)) {
      // Nothing happened (e.g. variable limit): the next event or tick tries again. No PM spam.
      console.log(`achievements: unlock gate ${a.id} for ${playerId} refused, will retry: ${errText(err)}`);
      return 'refused';
    }
    // The add may have landed: never pay on an unclear gate. If it did land, the reward stays unpaid.
    console.error(`achievements: UNPAID? unlock gate ${a.id} for ${playerId} gave no clear answer, nothing paid, check by hand: ${errText(err)}`);
    await pmTo(ctx, pog?.gameId, `Achievement ${a.name}: something went wrong while unlocking it. If it shows as unlocked without a reward, ask an admin.`);
    return 'unclear';
  }
  if (!won) return 'already';

  const t = await texts(ctx);
  if (a.points > 0) {
    try {
      await increment(ctx, POINTS_KEY, a.points, playerId);
    } catch (err) {
      // Only the leaderboard is behind; the next tick while online repairs it.
      console.error(`achievements: could not add ${a.points} points for ${a.id} to ${playerId}: ${errText(err)}`);
    }
  }
  if (!pog) {
    try {
      pog = await getPog(ctx, playerId);
    } catch (err) {
      console.error(`achievements: could not load player ${playerId}: ${errText(err)}`);
    }
  }
  const got = [];
  const notes = [];

  if (a.rewardCurrency > 0) {
    const paid = await payOrOwe(ctx, playerId, a.rewardCurrency, a.id);
    if (paid === 'paid') got.push(`${fmt(a.rewardCurrency)} ${t.currency}`);
    else if (paid === 'owed') notes.push(`${fmt(a.rewardCurrency)} ${t.currency} is saved for you and paid as soon as possible.`);
    else notes.push(`The ${fmt(a.rewardCurrency)} ${t.currency} reward may not have arrived. Ask an admin.`);
  }

  if (a.rewardItems.length > 0) {
    if (pog && pog.online) {
      const res = await giveItems(ctx, playerId, a.rewardItems);
      if (res.failed.length === 0) {
        got.push(...res.given);
      } else if (res.unclear) {
        got.push(...res.given);
        await saveDue(ctx, playerId, a.id, { items: res.failedItems });
        notes.push('Some item rewards may not have arrived. Ask an admin.');
      } else {
        got.push(...res.given);
        await saveDue(ctx, playerId, a.id, { items: res.failedItems });
        notes.push('Your item rewards are saved and given at the next check while you are online.');
      }
    } else {
      await saveDue(ctx, playerId, a.id, { items: a.rewardItems });
      notes.push('Your item rewards are given at the next check while you are online.');
    }
  }

  if (a.roleId) {
    try {
      await assignRole(ctx, playerId, a.roleId);
      got.push('a new role');
    } catch (err) {
      // Giving a role twice does no harm: save it and the tick tries again.
      console.error(`achievements: could not give role ${a.roleId} for ${a.id} to ${playerId}, will retry: ${errText(err)}`);
      await saveDue(ctx, playerId, a.id, { roleId: a.roleId });
      notes.push('Your role reward is given at the next check while you are online.');
    }
  }

  const reward = got.length ? ` Reward: ${got.join(', ')}.` : '';
  const title = a.title ? ` Title unlocked: ${a.title}.` : '';
  await pmTo(ctx, pog?.gameId, `Achievement unlocked: ${a.name}!${reward}${title}${notes.length ? ' ' + notes.join(' ') : ''}`);
  if (ctx.cfg.broadcastUnlocks) {
    const name = await playerName(playerId);
    await broadcast(ctx, `${name} unlocked the achievement ${a.name}!`);
  }
  console.log(`achievements: ${playerId} unlocked ${a.id}`);
  return 'won';
}

/**
 * Pays currency now, or saves it in the owed counter when the economy is off or Takaro clearly
 * refused (nothing was paid). Never retries a call with no clear answer: it may have paid.
 * 'paid' | 'owed' | 'unknown'.
 */
async function payOrOwe(ctx, playerId, amount, why) {
  if (await economyOn(ctx)) {
    try {
      await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(ctx.gameServerId, playerId, {
        currency: amount,
        source: 'reward',
        reason: `${REWARD_REASON}: ${why}`,
      });
      return 'paid';
    } catch (err) {
      if (!wasRefused(err)) {
        console.error(`achievements: UNCLEAR payout of ${amount} (${why}) to ${playerId}, check by hand: ${errText(err)}`);
        return 'unknown';
      }
      console.error(`achievements: payout of ${amount} (${why}) to ${playerId} refused, saved as owed: ${errText(err)}`);
    }
  }
  try {
    await increment(ctx, OWED_KEY, amount, playerId);
    return 'owed';
  } catch (err) {
    console.error(`achievements: UNPAID ${amount} (${why}) for ${playerId}: could not save it as owed: ${errText(err)}`);
    return 'unknown';
  }
}

/** { given: labels, failed: labels, failedItems, unclear } */
async function giveItems(ctx, playerId, items) {
  const out = { given: [], failed: [], failedItems: [], unclear: false };
  for (const it of items) {
    const label = `${it.amount}x ${await itemLabel(it.item)}`;
    try {
      await takaro.gameserver.gameServerControllerGiveItem(ctx.gameServerId, playerId, {
        name: it.item,
        amount: it.amount,
        quality: it.quality ?? '',
      });
      out.given.push(label);
    } catch (err) {
      out.failed.push(label);
      if (wasRefused(err)) {
        out.failedItems.push(it);
        console.error(`achievements: giving ${label} to ${playerId} refused, saved for later: ${errText(err)}`);
      } else {
        // May have arrived: do not hand it out again.
        out.unclear = true;
        console.error(`achievements: UNCLEAR item give ${label} to ${playerId}, check by hand: ${errText(err)}`);
      }
    }
  }
  return out;
}

async function itemLabel(itemId) {
  try {
    const res = await takaro.item.itemControllerFindOne(itemId);
    return res.data.data.name || itemId;
  } catch {
    return itemId;
  }
}

/** Saves rewards to give later: { items, roleId, tries }. */
async function saveDue(ctx, playerId, achId, due) {
  const items = due.items ?? [];
  if (!items.length && !due.roleId) return;
  // A unique suffix: a second save (after a reset) never collides with a row still waiting.
  const key = `${DUE_PREFIX}${achId}:${ctx.nowMs}-${Math.random().toString(36).slice(2, 8)}`;
  ctx.savedDue.add(key);
  try {
    await takaro.variable.variableControllerCreate({
      key,
      value: JSON.stringify({ items, roleId: due.roleId || '', tries: due.tries ?? 0 }),
      gameServerId: ctx.gameServerId,
      moduleId: ctx.moduleId,
      playerId,
    });
  } catch (err) {
    console.error(`achievements: UNPAID items/role of ${achId} for ${playerId}: could not save them: ${errText(err)}`);
  }
}

async function assignRole(ctx, playerId, roleId) {
  const body = ctx.cfg.roleScope === 'global' ? {} : { gameServerId: ctx.gameServerId };
  await takaro.player.playerControllerAssignRole(playerId, roleId, body);
}

/**
 * Gives saved rewards (items, role) to an online player. Deleting the row is the gate: only one
 * delete can succeed, so two runs never give the same items twice. What Takaro clearly refused is
 * saved again, up to MAX_DUE_TRIES tries; then the player is told to ask an admin.
 */
export async function deliverDue(ctx, playerId, rows, pog) {
  for (const row of rows) {
    try {
      await takaro.variable.variableControllerDelete(row.id);
    } catch (err) {
      console.log(`achievements: due row ${row.key} already taken: ${errText(err)}`);
      continue;
    }
    let saved;
    try {
      saved = JSON.parse(row.value);
    } catch {
      console.error(`achievements: UNPAID corrupt due row ${row.key} for ${playerId}: ${row.value}`);
      continue;
    }
    const items = Array.isArray(saved?.items) ? saved.items : [];
    const tries = int(saved?.tries, 0, 0, 1000) + 1;
    const achId = String(row.key).slice(DUE_PREFIX.length).split(':')[0];
    const res = await giveItems(ctx, playerId, items);
    let roleLeft = '';
    if (saved?.roleId) {
      try {
        await assignRole(ctx, playerId, String(saved.roleId));
        res.given.push('a new role');
      } catch (err) {
        // Giving a role twice does no harm, so any failure is tried again.
        roleLeft = String(saved.roleId);
        console.error(`achievements: role ${saved.roleId} of ${achId} for ${playerId} failed, will retry: ${errText(err)}`);
      }
    }
    if (res.failedItems.length || roleLeft) {
      if (tries >= MAX_DUE_TRIES) {
        console.error(`achievements: UNPAID rewards of ${achId} for ${playerId} after ${tries} tries: ${JSON.stringify({ items: res.failedItems, roleId: roleLeft })}`);
        await pmTo(ctx, pog.gameId, 'Some achievement rewards could not be given. Ask an admin.');
      } else {
        await saveDue(ctx, playerId, achId, { items: res.failedItems, roleId: roleLeft, tries });
      }
    }
    if (res.given.length) await pmTo(ctx, pog.gameId, `Achievement reward delivered: ${res.given.join(', ')}.`);
  }
}

/**
 * Pays owed currency. Runs only inside the cron tick gate, so never twice at once. The amount is taken
 * out of the counter first (atomic), then paid; a clear refusal puts it back.
 */
export async function payOwed(ctx) {
  if (!(await economyOn(ctx))) return;
  const t = await texts(ctx);
  for (const row of await rowsWithKey(ctx, OWED_KEY)) {
    const amount = rowInt(row);
    if (!row.playerId || amount <= 0) continue;
    try {
      await getPog(ctx, row.playerId);
    } catch (err) {
      // Gone from this server (404) or unreadable: kept for when they come back, one call per tick.
      console.log(`achievements: owed ${amount} for ${row.playerId} waits, player not loadable: ${errText(err)}`);
      continue;
    }
    let after;
    try {
      after = (await increment(ctx, OWED_KEY, -amount, row.playerId)).value;
    } catch (err) {
      console.error(`achievements: could not take owed ${amount} for ${row.playerId}, trying next run: ${errText(err)}`);
      continue;
    }
    if (after < 0) {
      // Someone else took it first: put back what we took and leave it.
      await increment(ctx, OWED_KEY, amount, row.playerId).catch((err) =>
        console.error(`achievements: could not put back owed ${amount} for ${row.playerId}: ${errText(err)}`),
      );
      continue;
    }
    try {
      await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(ctx.gameServerId, row.playerId, {
        currency: amount,
        source: 'reward',
        reason: `${REWARD_REASON}: saved rewards`,
      });
    } catch (err) {
      if (wasRefused(err)) {
        // 404 = the player is gone from this server: kept quietly in case they come back.
        const log = httpStatus(err) === 404 ? console.log : console.error;
        log(`achievements: owed payout ${amount} to ${row.playerId} refused, kept for later: ${errText(err)}`);
        await increment(ctx, OWED_KEY, amount, row.playerId).catch((e) =>
          console.error(`achievements: UNPAID owed ${amount} for ${row.playerId}: could not put it back: ${errText(e)}`),
        );
      } else {
        console.error(`achievements: UNCLEAR owed payout ${amount} to ${row.playerId}, check by hand: ${errText(err)}`);
      }
      continue;
    }
    try {
      const pog = await getPog(ctx, row.playerId);
      if (pog.online) await pmTo(ctx, pog.gameId, `Saved achievement rewards paid: ${fmt(amount)} ${t.currency}.`);
    } catch {
      // the money is paid; the PM is a nicety
    }
  }
}

// ---- cron ----------------------------------------------------------------------------------

/**
 * One cron run per 5-minute slot does the work: an overlapping or doubled run loses the gate.
 * Returns the minutes of playtime to credit, or null when another run has this slot.
 */
export async function takeTick(ctx) {
  const slotMs = TICK_SLOT_MIN * 60000;
  const slot = Math.floor(ctx.nowMs / slotMs) * TICK_SLOT_MIN;
  const rows = await takaro.variable.variableControllerSearch({
    filters: { key: [LASTTICK_KEY], gameServerId: [ctx.gameServerId], moduleId: [ctx.moduleId] },
  });
  if (!(await gate(ctx, `${TICK_PREFIX}${slot}`, null, 3 * slotMs))) return null;
  const last = rows.data.data[0];
  const lastMs = last ? Number(last.value) : NaN;
  let minutes = TICK_SLOT_MIN;
  if (Number.isFinite(lastMs) && lastMs < ctx.nowMs) {
    minutes = Math.min(MAX_TICK_CREDIT_MIN, Math.round((ctx.nowMs - lastMs) / 60000));
  }
  const value = String(ctx.nowMs);
  try {
    if (last) await takaro.variable.variableControllerUpdate(last.id, { value });
    else {
      await takaro.variable.variableControllerCreate({
        key: LASTTICK_KEY,
        value,
        gameServerId: ctx.gameServerId,
        moduleId: ctx.moduleId,
      });
    }
  } catch (err) {
    // Only the next credit is affected (it is capped anyway): this slot's playtime still counts.
    console.error(`achievements: could not save the tick time: ${errText(err)}`);
  }
  return minutes;
}

export function dayOf(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Counts a new UTC day for this player at most once (atomic day gate). The stat is added inside the
 * gate; if that fails the gate is given back and the next tick tries again.
 */
export async function countDay(ctx, playerId, parsed, pog) {
  const today = dayOf(ctx.nowMs);
  if (parsed.lastDay === today) return false;
  const won = await onceGated(ctx, `${DAY_PREFIX}${today}`, playerId, 48 * 3600 * 1000, () =>
    addStat(ctx, playerId, 'daysPlayed', 1, { pog }),
  );
  if (!won) return false;
  try {
    const rows = await takaro.variable.variableControllerSearch({
      filters: { key: [LASTDAY_KEY], gameServerId: [ctx.gameServerId], moduleId: [ctx.moduleId], playerId: [playerId] },
    });
    const row = rows.data.data[0];
    if (row) await takaro.variable.variableControllerUpdate(row.id, { value: today });
    else {
      await takaro.variable.variableControllerCreate({
        key: LASTDAY_KEY,
        value: today,
        gameServerId: ctx.gameServerId,
        moduleId: ctx.moduleId,
        playerId,
      });
    }
  } catch (err) {
    // Only a shortcut: the day gate already stops a second count today.
    console.error(`achievements: could not save last day for ${playerId}: ${errText(err)}`);
  }
  return true;
}

// ---- hook gates ----------------------------------------------------------------------------

/** A vote counts once, even when the event is delivered twice. */
export async function countVote(ctx, playerId, voteId, pog) {
  return onceGated(ctx, `${VOTE_PREFIX}${voteId}`, playerId, 90 * 24 * 3600 * 1000, () =>
    addStat(ctx, playerId, 'votes', 1, { pog }),
  );
}

/** A kill on the same victim counts once per cooldown. */
export async function countPvpKill(ctx, killerId, victimId, pog) {
  const minutes = ctx.cfg.pvpRepeatCooldownMinutes;
  const work = () => addStat(ctx, killerId, 'pvpKills', 1, { pog });
  if (minutes <= 0) {
    await work();
    return true;
  }
  return onceGated(ctx, `${PVP_PREFIX}${victimId}`, killerId, minutes * 60000, work);
}

// ---- texts ---------------------------------------------------------------------------------

export function statLabel(stat, currency) {
  switch (stat) {
    case 'kills':
      return 'Kills';
    case 'pvpKills':
      return 'PvP kills';
    case 'deaths':
      return 'Deaths';
    case 'playtimeMinutes':
      return 'Playtime';
    case 'daysPlayed':
      return 'Days played';
    case 'votes':
      return 'Votes';
    case 'currencyEarned':
      return `${currency} earned`;
    default:
      return stat;
  }
}

export function statValue(stat, value) {
  return stat === 'playtimeMinutes' ? formatMinutes(value) : fmt(value);
}

export function rewardText(a, currency) {
  const parts = [];
  if (a.rewardCurrency > 0) parts.push(`${fmt(a.rewardCurrency)} ${currency}`);
  if (a.rewardItems.length) parts.push(`${a.rewardItems.length} item${a.rewardItems.length === 1 ? '' : 's'}`);
  if (a.roleId) parts.push('a role');
  if (a.title) parts.push(`title ${a.title}`);
  return parts.join(', ');
}
