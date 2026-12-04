import { takaro, data, checkPermission, TakaroUserError } from '@takaro/helpers';

export const OWNED_KEY = 'ib_owned';
export const PENDING_KEY = 'ib_pending';
export const LOCK_KEY = 'ib_lock';
export const USE_PERMISSION = 'IDLE_BUSINESS_USE';
export const VIP_PERMISSION = 'IDLE_BUSINESS_VIP_BONUS';
const TICK_PREFIX = 'ib_tick';
const LOCK_TTL_MS = 60000;
const MAX_VIP_BONUS = 500;
const PAGE_SIZE = 100;
const ID_BATCH = 50;
// Upper bound for income per round and for the uncollected balance: far below Number.MAX_SAFE_INTEGER.
export const MAX_MONEY = 1e13;

// ---- settings + text -----------------------------------------------------------------------

export async function getSetting(key, gameServerId = data.gameServerId) {
  const res = await takaro.settings.settingsControllerGetOne(key, gameServerId);
  return res.data.data.value;
}

/** Prefix + currency name. Refuses with a clear message when the economy is off. */
export async function loadContext() {
  const [prefix, currencyName, economyEnabled] = await Promise.all([
    getSetting('commandPrefix'),
    getSetting('currencyName'),
    getSetting('economyEnabled'),
  ]);
  if (String(economyEnabled) !== 'true') {
    throw new TakaroUserError('The economy is turned off on this server, so businesses are closed.');
  }
  return { prefix, currencyName };
}

export function requireUse(pog) {
  if (!checkPermission(pog, USE_PERMISSION)) {
    throw new TakaroUserError('You do not have permission to run businesses on this server.');
  }
}

export function formatAmount(n) {
  return Math.floor(Number(n) || 0).toLocaleString('en-US');
}

export function money(n, currencyName) {
  return `${formatAmount(n)} ${currencyName}`;
}

/** 10 -> "10m", 60 -> "1h", 90 -> "1h 30m". */
export function formatMinutes(total) {
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h}h ${m}m`;
  return h ? `${h}h` : `${m}m`;
}

/** One chat line: no line breaks. */
export function oneLine(text) {
  return String(text).replace(/[\r\n]+/g, ' ').trim();
}

// ---- business types ------------------------------------------------------------------------

/** "Bunker  Bar!" -> "bunker bar". Used to match typed names and as the stored key. */
export function keyOf(name) {
  // Any script works ("Бар", "Café" -> "cafe"); accents are dropped so they need not be typed.
  return String(name ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function int(value, fallback, min, max) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Valid business types from the config, first one wins on duplicate names. */
export function businessTypes(cfg) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(cfg.businesses) ? cfg.businesses : []) {
    const name = oneLine(raw?.name ?? '');
    const key = keyOf(name);
    if (!key || seen.has(key)) continue;
    const buyPrice = int(raw.buyPrice, 0, 0, 1e9);
    if (buyPrice < 1) continue;
    seen.add(key);
    out.push({
      key,
      name,
      buyPrice,
      income: int(raw.incomePerInterval, 0, 0, 1e7),
      growth: int(raw.upgradeGrowthPercent, 160, 100, 1000),
      maxLevel: int(raw.maxLevel, 10, 1, 100),
    });
  }
  return out;
}

/**
 * Cost to go from `level` to level + 1, in whole numbers: price, then x growth% per level, rounded down
 * each step. null when it would not fit in a safe integer (treated as "cannot upgrade").
 */
export function upgradeCost(type, level) {
  let cost = BigInt(type.buyPrice);
  for (let i = 0; i < level; i++) {
    cost = (cost * BigInt(type.growth)) / 100n;
    if (cost > BigInt(MAX_MONEY)) return null;
  }
  return Number(cost);
}

/** floor(amount x percent / 100) without losing precision on big amounts. */
export function percentOf(amount, percent) {
  return Number((BigInt(Math.floor(amount)) * BigInt(Math.floor(percent))) / 100n);
}

/**
 * Finds what the player typed: a list number, the exact name, or a unique start / part of a name.
 * `list` items need { key, name }. Returns the item, or throws a user error.
 */
export function resolve(list, input, prefix, what = 'business') {
  const text = oneLine(input ?? '');
  if (!text || text === '-') {
    throw new TakaroUserError(`Name the ${what}. Type ${prefix}businesses to see the list.`);
  }
  if (/^\d+$/.test(text)) {
    const item = list[Number(text) - 1];
    if (item) return item;
  }
  const key = keyOf(text);
  if (key) {
    const exact = list.find((b) => b.key === key);
    if (exact) return exact;
    const starts = list.filter((b) => b.key.startsWith(key));
    if (starts.length === 1) return starts[0];
    const parts = starts.length ? starts : list.filter((b) => b.key.includes(key));
    if (parts.length === 1) return parts[0];
    if (parts.length > 1) {
      throw new TakaroUserError(`"${text}" fits more than one: ${parts.map((b) => b.name).join(', ')}. Type more of the name.`);
    }
  }
  throw new TakaroUserError(`There is no ${what} called "${text}". Type ${prefix}businesses to see the list.`);
}

/**
 * The words after the command. Takaro hands string arguments over one word at a time, so the
 * full chat line is read when there is one ("buybusiness bunker bar").
 */
export function typedName(chatMessage, args, prefix) {
  const raw = typeof chatMessage?.msg === 'string' ? chatMessage.msg.trim() : '';
  if (raw) {
    const body = prefix && raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
    const match = body.trim().match(/^\S+\s*([\s\S]*)$/);
    if (match && match[1].trim()) return match[1].trim();
  }
  return String(args?.business ?? '').trim();
}

// ---- player state --------------------------------------------------------------------------

export function parseJson(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/** { name, businesses: { [key]: { name, level, invested } } } with bad entries dropped. */
export function parseOwned(row) {
  const value = row ? parseJson(row.value, {}) : {};
  // No prototype: a business named "constructor" must not look owned.
  const businesses = Object.create(null);
  const src = value && typeof value.businesses === 'object' && value.businesses ? value.businesses : {};
  for (const [key, b] of Object.entries(src)) {
    const level = Math.floor(Number(b?.level));
    const invested = Math.floor(Number(b?.invested));
    if (!Number.isSafeInteger(level) || level < 1) continue;
    businesses[key] = {
      name: String(b.name ?? key),
      level,
      invested: Number.isSafeInteger(invested) && invested > 0 ? invested : 0,
    };
  }
  return { name: typeof value?.name === 'string' ? value.name : '', businesses };
}

async function findRow(key, playerId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: {
      key: [key],
      gameServerId: [data.gameServerId],
      moduleId: [data.module.moduleId],
      playerId: [playerId],
    },
  });
  return res.data.data[0] ?? null;
}

export async function loadOwned(playerId) {
  const row = await findRow(OWNED_KEY, playerId);
  return { row, owned: parseOwned(row) };
}

export async function saveOwned(playerId, entry) {
  const value = JSON.stringify(entry.owned);
  if (entry.row) {
    await takaro.variable.variableControllerUpdate(entry.row.id, { value });
    return;
  }
  const res = await takaro.variable.variableControllerCreate({
    key: OWNED_KEY,
    value,
    gameServerId: data.gameServerId,
    moduleId: data.module.moduleId,
    playerId,
  });
  entry.row = res.data.data;
}

export function totalInvested(owned) {
  return Object.values(owned.businesses).reduce((sum, b) => sum + b.invested, 0);
}

/** Extra income % from the VIP permission count, 0..500. */
export function vipBonus(pog) {
  const p = pog ? checkPermission(pog, VIP_PERMISSION) : false;
  if (!p || typeof p !== 'object') return 0;
  const count = Math.floor(Number(p.count));
  return Number.isFinite(count) && count > 0 ? Math.min(MAX_VIP_BONUS, count) : 0;
}

/** Income per interval of one owned business; 0 when its type was removed from the config. */
export function entryIncome(types, key, entry) {
  const type = types.find((t) => t.key === key);
  return type ? type.income * entry.level : 0;
}

export function incomePerInterval(types, owned, bonus) {
  let base = 0;
  for (const [key, entry] of Object.entries(owned.businesses)) base += entryIncome(types, key, entry);
  return Math.min(MAX_MONEY, percentOf(Math.min(base, MAX_MONEY), 100 + bonus));
}

export function capIntervals(cfg) {
  return Math.max(1, Math.floor((cfg.maxUncollectedHours * 60) / cfg.incomeIntervalMinutes));
}

/** Most a player's uncollected balance may hold. */
export function capFor(income, cfg) {
  return Math.min(MAX_MONEY, income * capIntervals(cfg));
}

export function pendingValue(row) {
  const n = row ? Math.floor(Number(row.value)) : 0;
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export async function loadPending(playerId) {
  return pendingValue(await findRow(PENDING_KEY, playerId));
}

/** Atomically adds `amount` (may be negative) to a player's uncollected balance. Returns the new value. */
export async function addPending(gameServerId, moduleId, playerId, amount) {
  const res = await takaro.variable.variableControllerIncrement({
    key: PENDING_KEY,
    amount,
    gameServerId,
    moduleId,
    playerId,
  });
  return Number(res.data.data.value);
}

// ---- API answers ---------------------------------------------------------------------------

function httpStatus(err) {
  const status = err?.response?.status ?? err?.status;
  if (status) return Number(status);
  const match = /status code (\d{3})/.exec(String(err?.message ?? ''));
  return match ? Number(match[1]) : null;
}

/**
 * True only for a clear refusal (4xx, not a timeout): then nothing happened. Any other error
 * (timeout, 5xx, network) may still have gone through, so it must never be undone automatically.
 */
export function wasRefused(err) {
  const status = httpStatus(err);
  return status !== null && status >= 400 && status < 500 && status !== 408;
}

// ---- gates ---------------------------------------------------------------------------------

/**
 * Per-player lock for buy / upgrade / sell / collect. The increment is atomic: of commands sent at once,
 * only one sees 1. Expires by itself, so a crash never locks a player out for long.
 */
export async function tryLock(playerId) {
  const res = await takaro.variable.variableControllerIncrement({
    key: LOCK_KEY,
    amount: 1,
    expiresAt: new Date(Date.now() + LOCK_TTL_MS).toISOString(),
    gameServerId: data.gameServerId,
    moduleId: data.module.moduleId,
    playerId,
  });
  if (Number(res.data.data.value) !== 1) return null;
  return { ...res.data.data, takenAtMs: Date.now() };
}

export async function takeLock(playerId) {
  const lock = await tryLock(playerId);
  if (!lock) throw new TakaroUserError('Your last business command is still running. Try again in a moment.');
  return lock;
}

export async function releaseLock(lock) {
  if (!lock) return;
  // Past its expiry the row may already be someone else's lock (an expired row is reused): leave it.
  if (lock.takenAtMs && Date.now() - lock.takenAtMs > LOCK_TTL_MS - 5000) return;
  try {
    await takaro.variable.variableControllerDelete(lock.id);
  } catch (err) {
    console.log(`idle-business: could not release lock: ${err?.message ?? err}`);
  }
}

/** Runs fn while holding the player's lock. */
export async function withLock(playerId, fn) {
  const lock = await takeLock(playerId);
  try {
    return await fn();
  } finally {
    await releaseLock(lock);
  }
}

/**
 * True for exactly one run per income interval: the interval number is in the key and the increment
 * is atomic, so a cron that fires twice (or overlaps itself) never pays the same interval twice.
 */
export async function takeTick(gameServerId, moduleId, minutes, nowMs) {
  const intervalMs = minutes * 60000;
  // Keyed by the minute the interval starts, not its length: changing the interval mid-round
  // does not pay that round again.
  const startMinute = Math.floor(nowMs / intervalMs) * minutes;
  const res = await takaro.variable.variableControllerIncrement({
    key: `${TICK_PREFIX}:${startMinute}`,
    amount: 1,
    expiresAt: new Date(nowMs + 2 * intervalMs + 60000).toISOString(),
    gameServerId,
    moduleId,
  });
  return Number(res.data.data.value) === 1 ? res.data.data : null;
}

// ---- currency ------------------------------------------------------------------------------

export async function walletOf(playerId) {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(data.gameServerId, playerId);
  return Number(res.data.data.currency) || 0;
}

/**
 * Takes `amount` from the wallet. Takaro refuses when the wallet is too small, so two buys at once can
 * never both be paid from the same money. Throws a user error when it cannot charge.
 */
export async function charge(playerId, amount, currencyName) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new TakaroUserError('That price is not valid. Ask an admin.');
  const wallet = await walletOf(playerId);
  const tooPoor = `You need ${money(amount, currencyName)}. You have ${money(wallet, currencyName)}.`;
  if (wallet < amount) throw new TakaroUserError(tooPoor);
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerDeductCurrency(data.gameServerId, playerId, { currency: amount });
  } catch (err) {
    if (wasRefused(err)) {
      console.log(`idle-business: charging ${amount} refused: ${err?.message ?? err}`);
      throw new TakaroUserError(tooPoor);
    }
    // May have been taken: nothing is handed out, an admin checks the wallet.
    console.error(`idle-business: charging ${amount} from ${playerId} gave no clear answer, check by hand: ${err?.message ?? err}`);
    throw new TakaroUserError('The payment did not finish cleanly, nothing was bought. If money left your wallet, tell an admin.');
  }
}

/**
 * Pays a player once. No retry: a call that timed out may still have paid, and a retry would pay twice.
 * Never throws. 'paid' | 'refused' (clear 4xx, nothing paid: safe to undo) | 'unknown' (may have paid:
 * never undo, an admin checks by hand).
 */
export async function payPlayer(playerId, amount, why) {
  if (!Number.isSafeInteger(amount) || amount <= 0) return 'paid';
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(data.gameServerId, playerId, { currency: amount });
    return 'paid';
  } catch (err) {
    const refused = wasRefused(err);
    console.error(
      `idle-business: paying ${amount} to ${playerId} (${why}) ${refused ? 'was refused' : 'gave no clear answer, check by hand'}: ${err?.message ?? err}`,
    );
    return refused ? 'refused' : 'unknown';
  }
}

/**
 * Saves owned businesses after the player was charged. 'saved' | 'refused' (clear 4xx: refund is safe) |
 * 'unknown' (the write may have landed: no refund, an admin checks). A failed save is read back once
 * so a write that did land counts as saved.
 */
export async function saveAfterCharge(playerId, entry, isSaved) {
  try {
    await saveOwned(playerId, entry);
    return 'saved';
  } catch (err) {
    if (wasRefused(err)) {
      console.error(`idle-business: saving for ${playerId} was refused: ${err?.message ?? err}`);
      return 'refused';
    }
    console.error(`idle-business: saving for ${playerId} gave no clear answer: ${err?.message ?? err}`);
    try {
      if (isSaved((await loadOwned(playerId)).owned)) return 'saved';
    } catch (readErr) {
      console.error(`idle-business: reading back for ${playerId} failed: ${readErr?.message ?? readErr}`);
    }
    return 'unknown';
  }
}

// ---- lists ---------------------------------------------------------------------------------

/** Every owned-businesses row of this installation. */
export async function allOwnedRows() {
  const rows = [];
  for (let page = 0; page < 100; page++) {
    const res = await takaro.variable.variableControllerSearch({
      filters: { key: [OWNED_KEY], gameServerId: [data.gameServerId], moduleId: [data.module.moduleId] },
      limit: PAGE_SIZE,
      page,
    });
    rows.push(...res.data.data);
    if (res.data.data.length < PAGE_SIZE) break;
  }
  return rows;
}

/** Map playerId -> row for one key, for the given players (searched in batches). */
export async function rowsFor(gameServerId, moduleId, key, playerIds) {
  const out = new Map();
  for (let i = 0; i < playerIds.length; i += ID_BATCH) {
    const res = await takaro.variable.variableControllerSearch({
      filters: { key: [key], gameServerId: [gameServerId], moduleId: [moduleId], playerId: playerIds.slice(i, i + ID_BATCH) },
      limit: PAGE_SIZE,
    });
    for (const row of res.data.data) if (row.playerId) out.set(row.playerId, row);
  }
  return out;
}

/** Online players with their roles (the VIP check needs them). */
export async function onlinePogs(gameServerId) {
  const out = [];
  for (let page = 0; page < 100; page++) {
    const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
      filters: { gameServerId: [gameServerId], online: [true] },
      limit: PAGE_SIZE,
      page,
    });
    out.push(...res.data.data);
    if (res.data.data.length < PAGE_SIZE) break;
  }
  return out;
}

export async function pmTo(gameServerId, gameId, message) {
  if (!gameId) return;
  try {
    await takaro.gameserver.gameServerControllerSendMessage(gameServerId, { message, opts: { recipient: { gameId } } });
  } catch (err) {
    console.log(`idle-business: PM failed: ${err?.message ?? err}`);
  }
}
