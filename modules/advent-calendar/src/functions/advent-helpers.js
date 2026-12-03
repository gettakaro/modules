import { takaro } from '@takaro/helpers';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;
export const CATCH_UP_PERMISSION = 'ADVENT_CALENDAR_CATCH_UP';
export const MANAGE_PERMISSION = 'ADVENT_CALENDAR_MANAGE';
const PROGRESS_PREFIX = 'advent_progress_';
const DOOR_PREFIX = 'advent_door_';
const CATCH_UP_PREFIX = 'advent_catchup_';
// Queued items: one row per failed delivery (advent_pending_<id>); the old shared row was advent_pending_items.
const PENDING_PREFIX = 'advent_pending_';
export const ANNOUNCED_KEY = 'advent_announced';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---------- calendar ----------

/** Parses 'MM-DD' (every year) or 'YYYY-MM-DD' (one year only). Returns null when invalid. */
export function parseStartDate(value) {
  const match = /^\s*(?:(\d{4})-)?(\d{1,2})-(\d{1,2})\s*$/.exec(String(value ?? ''));
  if (!match) return null;
  const year = match[1] ? Number(match[1]) : null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  // Real month length (MM-DD uses a leap year so Feb 29 is allowed; it rolls to Mar 1 in other years).
  const monthDays = new Date(Date.UTC(year ?? 2024, month, 0)).getUTCDate();
  if (day > monthDays) return null;
  return { year, month, day };
}

export function offsetMs(config) {
  const hours = Number(config.utcOffsetHours);
  if (!Number.isFinite(hours) || hours < -12 || hours > 14) return 0;
  return Math.round(hours * 60) * 60 * 1000;
}

/** A yearly (MM-DD) event is capped at 365 days so last year's event never overlaps this year's start. */
export function totalDays(config, start = parseStartDate(config.startDate)) {
  const n = Math.floor(Number(config.numberOfDays));
  const max = start && start.year === null ? 365 : 366;
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : 24;
}

/** Local midnight as a UTC-based day stamp (ms). */
function dayStamp(year, month, day) {
  return Date.UTC(year, month - 1, day);
}

/**
 * Where we are in the calendar right now.
 * status: 'before' | 'running' | 'after' | 'invalid'
 * Times ending in Ms are real instants; *Stamp values are local dates at 00:00 encoded as UTC.
 */
export function resolveEvent(config, nowMs) {
  const start = parseStartDate(config.startDate);
  const days = totalDays(config, start);
  const offset = offsetMs(config);
  if (!start) return { status: 'invalid', totalDays: days };

  const local = new Date(nowMs + offset);
  const todayStamp = dayStamp(local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate());

  let startStamp;
  if (start.year !== null) {
    startStamp = dayStamp(start.year, start.month, start.day);
  } else {
    const year = local.getUTCFullYear();
    const previous = dayStamp(year - 1, start.month, start.day);
    // An event that crosses New Year (e.g. Dec 25 + 14 days) may still be running from last year.
    startStamp = todayStamp < previous + days * DAY_MS ? previous : dayStamp(year, start.month, start.day);
  }
  const endStamp = startStamp + days * DAY_MS; // exclusive
  const base = {
    totalDays: days,
    startStamp,
    endStamp,
    eventKey: new Date(startStamp).toISOString().slice(0, 10),
    startsAtMs: startStamp - offset,
    endsAtMs: endStamp - offset,
  };
  if (todayStamp < startStamp) return { ...base, status: 'before' };
  if (todayStamp >= endStamp) return { ...base, status: 'after' };
  const today = Math.floor((todayStamp - startStamp) / DAY_MS) + 1;
  return { ...base, status: 'running', today, nextDoorMs: todayStamp + DAY_MS - offset };
}

export function doorDate(event, door) {
  const d = new Date(event.startStamp + (door - 1) * DAY_MS);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export function offsetLabel(config) {
  const minutes = offsetMs(config) / 60000;
  if (minutes === 0) return 'UTC';
  const sign = minutes > 0 ? '+' : '-';
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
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

// ---------- rewards ----------

function cleanItems(list) {
  return Array.isArray(list) ? list.filter((i) => i && i.item) : [];
}

/** The reward of one door. A row in `doors` replaces the default for that door completely. */
export function rewardForDoor(config, door, days) {
  const custom = (Array.isArray(config.doors) ? config.doors : []).find((d) => d && Number(d.day) === door);
  if (custom) {
    return {
      currency: Math.max(0, Math.floor(Number(custom.currency) || 0)),
      items: cleanItems(custom.items),
      roleId: custom.roleId || '',
      custom: true,
    };
  }
  if (door === days) {
    return {
      currency: Math.max(0, Math.floor(Number(config.lastDayCurrency) || 0)),
      items: cleanItems(config.lastDayItems),
      roleId: config.lastDayRoleId || '',
      custom: false,
    };
  }
  return {
    currency: Math.max(0, Math.floor(Number(config.dailyCurrency) || 0)),
    items: cleanItems(config.dailyItems),
    roleId: '',
    custom: false,
  };
}

async function itemName(id) {
  try {
    return (await takaro.item.itemControllerFindOne(id)).data.data.name || id;
  } catch {
    return id;
  }
}

async function roleName(id) {
  try {
    return (await takaro.role.roleControllerGetOne(id)).data.data.name || 'a special role';
  } catch {
    return 'a special role';
  }
}

/** "50 Takaro coins, 2x Medkit, role Elf" (sequential lookups: the sandbox caps parallel requests). */
export async function describeReward(reward, currencyName) {
  const parts = [];
  if (reward.currency > 0) parts.push(`${reward.currency} ${currencyName}`);
  for (const item of reward.items) parts.push(`${item.amount || 1}x ${await itemName(item.item)}`);
  if (reward.roleId) parts.push(`role ${await roleName(reward.roleId)}`);
  return parts.length > 0 ? parts.join(', ') : 'a surprise (nothing set yet)';
}

async function giveItems(gameServerId, playerId, items) {
  const failed = [];
  for (const item of items) {
    try {
      await takaro.gameserver.gameServerControllerGiveItem(gameServerId, playerId, {
        name: item.item,
        amount: item.amount || 1,
        // The API requires quality; '' means the game's default.
        quality: item.quality ?? '',
      });
    } catch (err) {
      console.error(`advent-calendar: give item ${item.item} to ${playerId} failed: ${err}`);
      failed.push(item);
    }
  }
  return failed;
}

function httpStatus(err) {
  const status = err && (err.status ?? (err.response && err.response.status));
  if (status) return Number(status);
  const match = /status code (\d{3})/.exec(String(err && err.message));
  return match ? Number(match[1]) : null;
}

async function balanceOf(gameServerId, playerId) {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(gameServerId, playerId);
  return Number(res.data.data.currency) || 0;
}

/**
 * Pays the currency of one door. Returns true when paid. When the call fails, the balance is read
 * again: a timeout can still have paid, and saying "not paid" then would let the player claim twice.
 */
async function payCurrency(gameServerId, playerId, amount) {
  let before = null;
  try {
    before = await balanceOf(gameServerId, playerId);
  } catch (err) {
    console.error(`advent-calendar: could not read balance of ${playerId}: ${err}`);
  }
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(gameServerId, playerId, { currency: amount });
    return true;
  } catch (err) {
    console.error(`advent-calendar: add currency to ${playerId} failed: ${err}`);
    if (before === null) return 'unknown';
    try {
      return (await balanceOf(gameServerId, playerId)) >= before + amount ? true : false;
    } catch {
      return 'unknown';
    }
  }
}

async function queueItems(gameServerId, moduleId, playerId, items, tag) {
  try {
    await takaro.variable.variableControllerCreate({
      key: `${PENDING_PREFIX}${tag}`,
      value: JSON.stringify(items),
      gameServerId,
      moduleId,
      playerId,
    });
    return true;
  } catch (err) {
    console.error(`advent-calendar: could not queue ${items.length} item(s) for ${playerId}: ${err}`);
    return false;
  }
}

async function hasRole(playerId, roleId) {
  try {
    const res = await takaro.player.playerControllerGetOne(playerId);
    const roles = res.data.data.roleAssignments || [];
    return roles.some((r) => r.roleId === roleId && !r.expiresAt);
  } catch {
    return false;
  }
}

/**
 * Pays one door. Currency first. Returns { paid } with paid = true | false | 'unknown'.
 * Only paid === false means nothing was given (the caller may then undo the claim).
 * After the currency nothing throws: failed items are queued for the next join, a failed role is logged.
 */
export async function giveReward({ gameServerId, moduleId, playerId, reward, config, nowMs, tag }) {
  const result = { paid: true, itemsQueued: 0, itemsLost: 0, roleFailed: false };
  if (reward.currency > 0) {
    result.paid = await payCurrency(gameServerId, playerId, reward.currency);
    if (result.paid !== true) return result;
  }
  if (reward.items.length > 0) {
    const failed = await giveItems(gameServerId, playerId, reward.items);
    if (failed.length > 0) {
      if (await queueItems(gameServerId, moduleId, playerId, failed, tag)) result.itemsQueued = failed.length;
      else result.itemsLost = failed.length;
    }
  }
  if (reward.roleId) {
    try {
      // Never replace a permanent role with an expiring one.
      if (!(await hasRole(playerId, reward.roleId))) {
        const body = { gameServerId };
        const roleDays = Number(config.roleDays) || 0;
        if (roleDays > 0) body.expiresAt = new Date(nowMs + roleDays * DAY_MS).toISOString();
        await takaro.player.playerControllerAssignRole(playerId, reward.roleId, body);
      }
    } catch (err) {
      console.error(`advent-calendar: assign role ${reward.roleId} to ${playerId} failed: ${err}`);
      result.roleFailed = true;
    }
  }
  return result;
}

/**
 * Gives queued items to a player who just joined. Each queue row is deleted BEFORE its items are
 * given: the delete succeeds only once, so two join hooks at the same time cannot both deliver it.
 * Returns how many items were delivered.
 */
export async function deliverPendingItems(gameServerId, moduleId, playerId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { gameServerId: [gameServerId], moduleId: [moduleId], playerId: [playerId] },
    search: { key: [PENDING_PREFIX] },
    limit: 100,
  });
  let delivered = 0;
  for (const row of res.data.data.filter((v) => v.key.startsWith(PENDING_PREFIX))) {
    const items = cleanItems(parseJson(row, []));
    try {
      await takaro.variable.variableControllerDelete(row.id);
    } catch (err) {
      if (httpStatus(err) !== 404) console.error(`advent-calendar: could not take queue row ${row.id}: ${err}`);
      continue; // someone else took it (or it is gone)
    }
    if (items.length === 0) continue;
    const failed = await giveItems(gameServerId, playerId, items);
    delivered += items.length - failed.length;
    if (failed.length > 0) await queueItems(gameServerId, moduleId, playerId, failed, `${row.id}_${Date.now()}`);
  }
  return delivered;
}

// ---------- variables ----------

export async function findVariable(key, gameServerId, moduleId, playerId) {
  const filters = { key: [key], gameServerId: [gameServerId], moduleId: [moduleId] };
  if (playerId) filters.playerId = [playerId];
  const res = await takaro.variable.variableControllerSearch({ filters });
  return res.data.data.length > 0 ? res.data.data[0] : null;
}

export function parseJson(variable, fallback) {
  if (!variable) return fallback;
  try {
    return JSON.parse(variable.value);
  } catch {
    return fallback;
  }
}

export async function saveVariable(key, gameServerId, moduleId, playerId, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const existing = await findVariable(key, gameServerId, moduleId, playerId);
  if (existing) {
    await takaro.variable.variableControllerUpdate(existing.id, { value: text });
  } else {
    const body = { key, value: text, gameServerId, moduleId };
    if (playerId) body.playerId = playerId;
    await takaro.variable.variableControllerCreate(body);
  }
}

/**
 * This player's progress for one event: { opened, catchUps, legacyCatchUps }.
 * The claim rows (doors, catch-up slots) are the truth; the progress row is a cache that can lag behind
 * when two commands save at the same time. legacyCatchUps = catch-ups counted before slot rows existed.
 */
export async function getProgress(event, gameServerId, moduleId, playerId) {
  const value = parseJson(await findVariable(PROGRESS_PREFIX + event.eventKey, gameServerId, moduleId, playerId), {});
  const cached = Array.isArray(value.opened) ? value.opened.map(Number) : [];
  const claimed = await claimedDoors(event, gameServerId, moduleId, playerId);
  const opened = [...new Set([...cached, ...claimed])].sort((a, b) => a - b);
  const slots = await catchUpsUsed(event, gameServerId, moduleId, playerId);
  const rowCatchUps = Number(value.catchUps) || 0;
  return { opened, catchUps: Math.max(rowCatchUps, slots), legacyCatchUps: Math.max(0, rowCatchUps - slots) };
}

/** Best effort: never throws (the reward was already paid when this runs). */
export async function saveProgress(event, gameServerId, moduleId, playerId, progress) {
  try {
    await saveVariable(PROGRESS_PREFIX + event.eventKey, gameServerId, moduleId, playerId, {
      opened: progress.opened,
      catchUps: progress.catchUps,
    });
  } catch (err) {
    console.error(`advent-calendar: could not save progress for ${playerId}: ${err}`);
  }
}

/**
 * Claims one door atomically: the variable key is unique, so a second create (double command,
 * two servers racing) gets a conflict. Returns the variable id, or null when already claimed.
 */
export async function claimDoor(event, door, gameServerId, moduleId, playerId, nowMs) {
  try {
    const res = await takaro.variable.variableControllerCreate({
      key: `${DOOR_PREFIX}${event.eventKey}_${door}`,
      value: String(nowMs),
      gameServerId,
      moduleId,
      playerId,
    });
    return res.data.data.id;
  } catch (err) {
    if (httpStatus(err) === 409) return null;
    throw err;
  }
}

/** Undoes a claim. Returns false when that failed (the door then stays claimed). */
export async function releaseDoor(claimId) {
  try {
    await takaro.variable.variableControllerDelete(claimId);
    return true;
  } catch (err) {
    console.error(`advent-calendar: could not release claim ${claimId}: ${err}`);
    return false;
  }
}

/** Every door this player claimed in this event (the claim rows are the truth, not the progress row). */
export async function claimedDoors(event, gameServerId, moduleId, playerId) {
  const prefix = `${DOOR_PREFIX}${event.eventKey}_`;
  const res = await takaro.variable.variableControllerSearch({
    filters: { gameServerId: [gameServerId], moduleId: [moduleId], playerId: [playerId] },
    search: { key: [prefix] },
    limit: 1000,
  });
  return res.data.data
    .filter((v) => v.key.startsWith(prefix))
    .map((v) => Number(v.key.slice(prefix.length)))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/**
 * Takes one catch-up slot atomically: slot n is a unique key, so of several commands at the same time
 * only one gets each slot. `used` = catch-ups already counted (old progress rows). Returns the slot
 * claim id, or null when all `limit` slots are taken.
 */
export async function claimCatchUpSlot(event, limit, used, gameServerId, moduleId, playerId, nowMs) {
  for (let n = used + 1; n <= limit; n++) {
    try {
      const res = await takaro.variable.variableControllerCreate({
        key: `${CATCH_UP_PREFIX}${event.eventKey}_${n}`,
        value: String(nowMs),
        gameServerId,
        moduleId,
        playerId,
      });
      return res.data.data.id;
    } catch (err) {
      if (httpStatus(err) !== 409) throw err;
    }
  }
  return null;
}

/** How many catch-up slots this player used in this event. */
export async function catchUpsUsed(event, gameServerId, moduleId, playerId) {
  const prefix = `${CATCH_UP_PREFIX}${event.eventKey}_`;
  const res = await takaro.variable.variableControllerSearch({
    filters: { gameServerId: [gameServerId], moduleId: [moduleId], playerId: [playerId] },
    search: { key: [prefix] },
    limit: 1000,
  });
  return res.data.data.filter((v) => v.key.startsWith(prefix)).length;
}

// ---------- settings / text ----------

export async function getSetting(key, gameServerId, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, gameServerId);
    const value = res.data.data.value;
    return value === undefined || value === null || value === '' ? fallback : value;
  } catch {
    return fallback;
  }
}

export async function getTextContext(gameServerId) {
  const prefix = await getSetting('commandPrefix', gameServerId, '/');
  const currency = await getSetting('currencyName', gameServerId, 'coins');
  return { prefix, currency };
}

export function eventName(config) {
  const name = String(config.eventName ?? '').trim();
  return name || 'Advent calendar';
}

/** Fills {placeholders}. Strips line breaks: 7D2D shows a message as one line. */
export function fill(template, values) {
  return String(template ?? '')
    .replace(/\{(\w+)\}/g, (match, key) => (values[key] === undefined ? match : String(values[key])))
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .trim();
}

export function listDoors(doors, max = 10) {
  const sorted = [...doors].sort((a, b) => a - b);
  const shown = sorted.slice(0, max).join(', ');
  return sorted.length > max ? `${shown} and ${sorted.length - max} more` : shown;
}
