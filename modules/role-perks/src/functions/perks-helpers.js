import { takaro, checkPermission } from '@takaro/helpers';

export const TIER_PERMISSION = 'ROLE_PERKS_TIER';
export const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CURRENCY = 1000000000;
const MAX_ITEM_AMOUNT = 100000;
const MAX_JOIN_COMMANDS = 10;
const KIT_PREFIX = 'perks_kit_';
const PENDING_PREFIX = 'perks_pending_';

// ---------- tiers ----------

function int(value, fallback, min, max) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function cleanItems(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((i) => i && typeof i.item === 'string' && i.item.trim() !== '')
    .map((i) => ({
      item: i.item,
      // Empty amount = 1. An amount below 1 switches the row off.
      amount: i.amount === undefined || i.amount === null || i.amount === '' ? 1 : int(i.amount, 0, 0, MAX_ITEM_AMOUNT),
      quality: i.quality === undefined || i.quality === null ? '' : String(i.quality),
    }))
    .filter((i) => i.amount >= 1);
}

/** The configured tiers, cleaned up and sorted from low to high. A duplicate tier number keeps its first row. */
export function getTiers(config) {
  const rows = Array.isArray(config.tiers) ? config.tiers : [];
  const seen = new Set();
  const tiers = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const tier = int(row.tier, 0, 0, 100);
    if (tier < 1 || seen.has(tier)) continue;
    seen.add(tier);
    tiers.push({
      tier,
      name: String(row.name ?? '').trim() || `Tier ${tier}`,
      kitCurrency: int(row.kitCurrency, 0, 0, MAX_CURRENCY),
      kitItems: cleanItems(row.kitItems),
      kitPeriodDays: int(row.kitPeriodDays, 30, 1, 365),
      joinCommands: (Array.isArray(row.joinCommands) ? row.joinCommands : [])
        .filter((c) => typeof c === 'string' && c.trim() !== '')
        .slice(0, MAX_JOIN_COMMANDS),
      joinMessage: String(row.joinMessage ?? ''),
      perksText: String(row.perksText ?? ''),
    });
  }
  return tiers.sort((a, b) => a.tier - b.tier);
}

/** The player's tier level from the permission: null = no permission, no count = 1. */
export function tierLevel(pog) {
  const perm = checkPermission(pog, TIER_PERMISSION);
  if (!perm) return null;
  const count = Math.floor(Number(perm.count));
  return Number.isFinite(count) && count > 0 ? count : 1;
}

/** The highest configured tier that is not above the player's level, or null. */
export function playerTier(config, pog) {
  const level = tierLevel(pog);
  if (level === null) return null;
  let best = null;
  for (const t of getTiers(config)) if (t.tier <= level) best = t;
  return best;
}

export function hasKit(tier, economyOn) {
  return tier.kitItems.length > 0 || (economyOn && tier.kitCurrency > 0);
}

// ---------- kit periods ----------

/**
 * One claim row per player holds the time of the last claim. Periods are rolling: the next kit is
 * ready kitPeriodDays after the last claim, using the period of the player's tier now. One row for
 * all tiers means a tier change never opens an extra claim.
 */
const CLAIM_KEY = `${KIT_PREFIX}claim`;
const CLAIM_ATTEMPTS = 3;

function readyAtOf(row, tier) {
  const at = Number(row.value);
  return Number.isFinite(at) ? at + tier.kitPeriodDays * DAY_MS : 0;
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

function httpStatus(err) {
  const status = err && (err.status ?? (err.response && err.response.status));
  if (status) return Number(status);
  const match = /status code (\d{3})/.exec(String(err && err.message));
  return match ? Number(match[1]) : null;
}

export async function findVariable(key, gameServerId, moduleId, playerId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [key], gameServerId: [gameServerId], moduleId: [moduleId], playerId: [playerId] },
  });
  return res.data.data[0] ?? null;
}

/** When the player's next kit is ready (ms), or null when it is ready now. */
export async function kitReadyAt(tier, gameServerId, moduleId, playerId, nowMs) {
  const row = await findVariable(CLAIM_KEY, gameServerId, moduleId, playerId);
  if (!row) return null;
  const readyAt = readyAtOf(row, tier);
  return nowMs >= readyAt ? null : readyAt;
}

/**
 * Claims the kit atomically. Creating the claim row is the only gate: the key is unique per player,
 * so of several commands at the same time only one creates it (the others get a 409). An old claim
 * whose period is over is deleted by its own id first; a racer that deleted the same old row still
 * loses on the create. Returns { claimId } on success, else { claimId: null, readyAtMs } (readyAtMs
 * is null when another claim is in progress).
 */
export async function claimKit(tier, gameServerId, moduleId, playerId, nowMs) {
  for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt++) {
    try {
      const res = await takaro.variable.variableControllerCreate({
        key: CLAIM_KEY,
        value: String(nowMs),
        gameServerId,
        moduleId,
        playerId,
      });
      return { claimId: res.data.data.id };
    } catch (err) {
      if (httpStatus(err) !== 409) throw err;
    }
    const row = await findVariable(CLAIM_KEY, gameServerId, moduleId, playerId);
    if (!row) continue;
    const readyAt = readyAtOf(row, tier);
    if (nowMs < readyAt) return { claimId: null, readyAtMs: readyAt };
    try {
      await takaro.variable.variableControllerDelete(row.id);
    } catch (err) {
      if (httpStatus(err) !== 404) throw err;
    }
  }
  return { claimId: null, readyAtMs: null };
}

export async function releaseClaim(claimId) {
  try {
    await takaro.variable.variableControllerDelete(claimId);
    return true;
  } catch (err) {
    console.error(`role-perks: could not release claim ${claimId}: ${err}`);
    return false;
  }
}

// ---------- paying ----------

/** A 4xx answer (not a timeout or rate limit) means the call was refused, so nothing was given. */
function wasRefused(err) {
  const status = httpStatus(err);
  return status !== null && status >= 400 && status < 500 && status !== 408;
}

async function balanceOf(gameServerId, playerId) {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(gameServerId, playerId);
  return Number(res.data.data.currency) || 0;
}

/**
 * Pays currency. Returns true | false | 'unknown'. false only when the API refused the call (4xx):
 * a timeout or 5xx can still have paid, and "not paid" would then let the player claim twice. The
 * balance is read again only to confirm a payment, never to prove that none happened.
 */
export async function payCurrency(gameServerId, playerId, amount) {
  let before = null;
  try {
    before = await balanceOf(gameServerId, playerId);
  } catch (err) {
    console.error(`role-perks: could not read balance of ${playerId}: ${err}`);
  }
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(gameServerId, playerId, { currency: amount });
    return true;
  } catch (err) {
    console.error(`role-perks: add currency to ${playerId} failed: ${err}`);
    if (wasRefused(err)) return false;
    if (before !== null) {
      try {
        if ((await balanceOf(gameServerId, playerId)) >= before + amount) return true;
      } catch {
        // fall through
      }
    }
    return 'unknown';
  }
}

/**
 * Gives items one by one (sequential: the sandbox caps parallel requests). Returns
 * { given, failed, unsure }: failed = refused (safe to give again), unsure = timeout or server
 * error (may have arrived, so never given again automatically).
 */
export async function giveItems(gameServerId, playerId, items) {
  const given = [];
  const failed = [];
  const unsure = [];
  for (const item of items) {
    try {
      await takaro.gameserver.gameServerControllerGiveItem(gameServerId, playerId, {
        name: item.item,
        amount: item.amount,
        quality: item.quality,
      });
      given.push(item);
    } catch (err) {
      console.error(`role-perks: give item ${item.item} x${item.amount} to ${playerId} failed: ${err}`);
      (wasRefused(err) ? failed : unsure).push(item);
    }
  }
  return { given, failed, unsure };
}

export async function queueItems(gameServerId, moduleId, playerId, items, tag) {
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
    console.error(`role-perks: could not keep ${JSON.stringify(items)} for ${playerId}: ${err}`);
    return false;
  }
}

async function pendingRows(gameServerId, moduleId, playerId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { gameServerId: [gameServerId], moduleId: [moduleId], playerId: [playerId] },
    search: { key: [PENDING_PREFIX] },
    limit: 100,
  });
  return res.data.data.filter((v) => v.key.startsWith(PENDING_PREFIX));
}

export async function hasPendingItems(gameServerId, moduleId, playerId) {
  return (await pendingRows(gameServerId, moduleId, playerId)).length > 0;
}

/**
 * Gives kept items. Called from perkkit, not on join: then the player has surely spawned. Each row is
 * deleted BEFORE its items are given: the delete works only once, so two commands at the same time
 * cannot both deliver it. Returns { given, unsure } item lists.
 */
export async function deliverPendingItems(gameServerId, moduleId, playerId) {
  const given = [];
  const unsure = [];
  for (const row of await pendingRows(gameServerId, moduleId, playerId)) {
    let items = [];
    try {
      items = cleanItems(JSON.parse(row.value));
    } catch {
      items = [];
    }
    try {
      await takaro.variable.variableControllerDelete(row.id);
    } catch (err) {
      if (httpStatus(err) !== 404) console.error(`role-perks: could not take kept items ${row.id}: ${err}`);
      continue;
    }
    if (items.length === 0) continue;
    const result = await giveItems(gameServerId, playerId, items);
    given.push(...result.given);
    unsure.push(...result.unsure);
    if (result.failed.length > 0) await queueItems(gameServerId, moduleId, playerId, result.failed, `${row.id}_r`);
  }
  return { given, unsure };
}

// ---------- text ----------

export async function getSetting(key, gameServerId, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, gameServerId);
    const value = res.data.data.value;
    return value === undefined || value === null || value === '' ? fallback : value;
  } catch {
    return fallback;
  }
}

export async function getContext(gameServerId) {
  const prefix = await getSetting('commandPrefix', gameServerId, '/');
  const currency = await getSetting('currencyName', gameServerId, 'coins');
  const economy = await getSetting('economyEnabled', gameServerId, 'false');
  return { prefix, currency, economyOn: String(economy) === 'true' };
}

/** Fills {placeholders}. Line breaks become spaces: 7D2D shows a message as one line. */
export function fill(template, values) {
  return String(template ?? '')
    .replace(/\{(\w+)\}/g, (match, key) => (values[key] === undefined ? match : String(values[key])))
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .trim();
}

async function itemName(id) {
  try {
    return (await takaro.item.itemControllerFindOne(id)).data.data.name || id;
  } catch {
    return id;
  }
}

/** "500 coins, 2x Medkit" (sequential lookups). */
export async function describeKit(tier, ctx) {
  const parts = [];
  if (ctx.economyOn && tier.kitCurrency > 0) parts.push(`${tier.kitCurrency} ${ctx.currency}`);
  for (const item of tier.kitItems) parts.push(`${item.amount}x ${await itemName(item.item)}`);
  return parts.join(', ');
}

export async function describeItems(items) {
  const parts = [];
  for (const item of items) parts.push(`${item.amount}x ${await itemName(item.item)}`);
  return parts.join(', ');
}

export function periodLabel(days) {
  return days === 1 ? 'every day' : `every ${days} days`;
}

// ---------- console commands ----------

/** Keeps a player name safe inside a console command: no quotes, separators or line breaks. */
function consoleSafe(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9_\-.]/g, '');
}

/** A player name is used only when it is safe as it is: a name with spaces or quotes would split or break the command. */
function consoleName(name) {
  const value = String(name ?? '');
  return /^[A-Za-z0-9_.][A-Za-z0-9_\-.]*$/.test(value) ? value : '';
}

/** Fills a join command. Returns null when it uses a placeholder that is empty (or unsafe) for this player. */
export function buildJoinCommand(template, player, pog) {
  const values = {
    player: consoleName(player.name),
    gameId: consoleSafe(pog.gameId),
    steamId: consoleSafe(player.steamId),
  };
  let missing = false;
  const command = String(template).replace(/\{(\w+)\}/g, (match, key) => {
    if (!(key in values)) return match;
    if (!values[key]) missing = true;
    return values[key];
  });
  if (missing) return null;
  return command.replace(/[\r\n]+/g, ' ').trim();
}

/** Runs the tier's join commands one by one. Never throws: a game without console support just logs. */
export async function runJoinCommands(gameServerId, tier, player, pog) {
  let ok = 0;
  for (const template of tier.joinCommands) {
    const command = buildJoinCommand(template, player, pog);
    if (!command) {
      console.log(`role-perks: skipped "${template}" for ${player.name}: a placeholder is empty`);
      continue;
    }
    try {
      const res = await takaro.gameserver.gameServerControllerExecuteCommand(gameServerId, { command });
      const result = res?.data?.data;
      if (result && result.success === false) {
        console.log(`role-perks: "${command}" failed: ${result.errorMessage ?? result.rawResult ?? 'no reason given'}`);
      } else {
        ok++;
      }
    } catch (err) {
      console.log(`role-perks: could not run "${command}" (does this game support console commands?): ${err}`);
    }
  }
  return ok;
}

/** Private message by game id. Never throws. */
export async function pm(gameServerId, gameId, message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(gameServerId, { message, opts: { recipient: { gameId } } });
  } catch (err) {
    console.log(`role-perks: PM to ${gameId} failed: ${err}`);
  }
}
