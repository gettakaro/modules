import { takaro } from '@takaro/helpers';

export const REDEEM_PERMISSION = 'PROMO_CODES_REDEEM';
export const MANAGE_PERMISSION = 'PROMO_CODES_MANAGE';
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const PAGE_SIZE = 100;
const MAX_ITEM_AMOUNT = 100000;
const MAX_PENDING_ATTEMPTS = 5;
const CODE_RE = /^[A-Z0-9_-]{3,32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Variables (all scoped to this game server and module):
//   promo_def:<CODE>              a code made in chat (no player)
//   promo_off:<CODE>              the code is disabled (no player)
//   promo_uses:<CODE>:<id>        atomic use counter of one code version
//   promo_claim:<CODE>:<id>       one per player who redeemed: the once-per-player gate and the audit log
//   promo_pending:<tag>           items that could not be given, delivered on next join (per player)
//   promo_wrong                   unknown codes typed this hour (per player, expires)
// <id> changes when a code is deleted and made again, so old redemptions do not block the new code.
const defKey = (code) => `promo_def:${code}`;
const offKey = (code) => `promo_off:${code}`;
const usesKey = (code, id) => `promo_uses:${code}:${id}`;
const claimKey = (code, id) => `promo_claim:${code}:${id}`;
const CLAIM_PREFIX = 'promo_claim:';
const PENDING_PREFIX = 'promo_pending:';
const WRONG_KEY = 'promo_wrong';
export const CONFIG_ID = 'cfg';

// ---------- small helpers ----------

export function normalizeCode(raw) {
  return String(raw ?? '').trim().toUpperCase();
}

export function validCode(code) {
  return CODE_RE.test(code);
}

export function parseJson(raw, fallback) {
  try {
    const value = JSON.parse(raw);
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

export function httpStatus(err) {
  const status = err && (err.status ?? (err.response && err.response.status));
  if (status) return Number(status);
  const match = /status code (\d{3})/.exec(String(err && err.message));
  return match ? Number(match[1]) : null;
}

/** A whole number from 0 to max, or null when the value is not one (NaN, negative, fraction, too big). */
export function wholeNumber(value, max) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || n > max) return null;
  return n;
}

export function currencyCap(config) {
  const cap = Number(config.maxCurrencyPerCode);
  return Number.isSafeInteger(cap) && cap >= 1 ? cap : 1000000;
}

export function cleanItems(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry.item !== 'string' || !entry.item.trim()) continue;
    const amount = entry.amount === undefined || entry.amount === null || entry.amount === '' ? 1 : wholeNumber(entry.amount, MAX_ITEM_AMOUNT);
    if (!amount) continue;
    const item = { item: entry.item.trim(), amount };
    if (entry.quality) item.quality = String(entry.quality);
    out.push(item);
  }
  return out;
}

/**
 * "item:amount[:quality]" tokens from the admin command. Returns { items } or { error }.
 * Item names may hold colons themselves (Minecraft: minecraft:diamond:3), so the amount is the first
 * part after the name that starts like a number; everything before it is the item name.
 */
export function parseItemTokens(tokens) {
  const items = [];
  for (const token of tokens) {
    const parts = token.split(':');
    while (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
    let at = parts.findIndex((part, i) => i > 0 && /^[-+]?\.?\d/.test(part));
    if (at === -1) at = parts.length;
    const name = parts.slice(0, at).join(':');
    const amountRaw = parts[at];
    const quality = parts.slice(at + 1).join(':');
    if (!name) return { error: `Item "${token}" is not valid. Use item:amount, for example medicalBandage:5.` };
    const amount = amountRaw === undefined || amountRaw === '' ? 1 : wholeNumber(amountRaw, MAX_ITEM_AMOUNT);
    if (!amount) return { error: `Item "${token}": the amount must be a whole number from 1 to ${MAX_ITEM_AMOUNT}.` };
    const item = { item: name, amount };
    if (quality) item.quality = quality;
    items.push(item);
  }
  return { items };
}

export async function getSetting(key, gameServerId, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, gameServerId);
    const value = res.data.data.value;
    return value === undefined || value === null || value === '' ? fallback : value;
  } catch {
    return fallback;
  }
}

export async function textContext(gameServerId) {
  const prefix = await getSetting('commandPrefix', gameServerId, '/');
  const currency = await getSetting('currencyName', gameServerId, 'coins');
  return { prefix, currency };
}

/** The words after the trigger, read from the full chat line (text arguments only give the first word). */
export function wordsAfterTrigger(chatMessage, prefix, fallbackWords) {
  const raw = typeof chatMessage?.msg === 'string' ? chatMessage.msg.trim() : '';
  if (raw) {
    const body = prefix && raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
    const words = body.trim().split(/\s+/).filter(Boolean);
    if (words.length > 0) return words.slice(1);
  }
  return fallbackWords.filter((w) => w && w !== '-');
}

export function formatDate(ms) {
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

export function formatLeft(ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return `${h}h`;
  return `${minutes}m`;
}

// ---------- variables ----------

async function searchAll(body) {
  const all = [];
  for (let page = 0; page < 100; page++) {
    const res = await takaro.variable.variableControllerSearch({ ...body, limit: PAGE_SIZE, page });
    const rows = res.data.data;
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  return all;
}

async function findOne(gameServerId, moduleId, key, playerId) {
  const filters = { key: [key], gameServerId: [gameServerId], moduleId: [moduleId] };
  if (playerId) filters.playerId = [playerId];
  const res = await takaro.variable.variableControllerSearch({ filters });
  return res.data.data[0] ?? null;
}

async function deleteRow(row) {
  if (!row) return true;
  try {
    await takaro.variable.variableControllerDelete(row.id);
    return true;
  } catch (err) {
    if (httpStatus(err) === 404) return true;
    console.error(`promo-codes: could not delete ${row.key}: ${err}`);
    return false;
  }
}

// ---------- code definitions ----------

function endOfDayMs(dateText) {
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(String(dateText ?? ''));
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1) - 1;
  return Number.isFinite(ms) ? ms : null;
}

/** Codes from the config, keyed by upper-case code. Invalid rows are skipped (and logged). */
export function configCodes(config) {
  const map = new Map();
  for (const row of Array.isArray(config.codes) ? config.codes : []) {
    const code = normalizeCode(row && row.code);
    if (!validCode(code)) {
      console.error(`promo-codes: config code "${row && row.code}" is not valid, skipped`);
      continue;
    }
    if (map.has(code)) continue;
    const expiresText = String(row.expiresOn ?? '').trim();
    const expiresAt = expiresText ? endOfDayMs(expiresText) : null;
    map.set(code, {
      code,
      id: CONFIG_ID,
      source: 'config',
      currency: Number(row.currency ?? 0),
      maxUses: Number(row.maxUses ?? 0),
      // A broken date must not make the code endless: treat it as expired.
      expiresAt: expiresText && expiresAt === null ? 0 : expiresAt,
      items: Array.isArray(row.items) ? row.items : [],
    });
  }
  return map;
}

/** One code (chat-made first, then config), with its disabled flag. Null when unknown. */
export async function findCode(gameServerId, mod, code) {
  const { moduleId, userConfig: config } = mod;
  let def = null;
  const row = await findOne(gameServerId, moduleId, defKey(code));
  if (row) {
    const value = parseJson(row.value, null);
    if (value && value.id) def = { ...value, code, source: 'chat', row };
  }
  if (!def) def = configCodes(config).get(code) ?? null;
  if (!def) return null;
  const off = await findOne(gameServerId, moduleId, offKey(code));
  return { ...def, disabled: Boolean(off), offRow: off };
}

/** Every code: chat-made and config, sorted by name. */
export async function allCodes(gameServerId, mod) {
  const { moduleId, userConfig: config } = mod;
  const rows = await searchAll({ filters: { gameServerId: [gameServerId], moduleId: [moduleId] }, search: { key: ['promo_'] } });
  const byCode = new Map();
  const off = new Set();
  const uses = new Map();
  for (const row of rows) {
    if (row.playerId) continue;
    if (row.key.startsWith('promo_def:')) {
      const value = parseJson(row.value, null);
      const code = row.key.slice('promo_def:'.length);
      if (value && value.id) byCode.set(code, { ...value, code, source: 'chat' });
    } else if (row.key.startsWith('promo_off:')) {
      off.add(row.key.slice('promo_off:'.length));
    } else if (row.key.startsWith('promo_uses:')) {
      uses.set(row.key.slice('promo_uses:'.length), Number(row.value) || 0);
    }
  }
  for (const [code, def] of configCodes(config)) if (!byCode.has(code)) byCode.set(code, def);
  return [...byCode.values()]
    .map((def) => ({ ...def, disabled: off.has(def.code), used: uses.get(`${def.code}:${def.id}`) ?? 0 }))
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

/** The reward of a code after the safety checks. Returns { reward } or { error } (text for the player). */
export function safeReward(def, config) {
  const cap = currencyCap(config);
  const currency = wholeNumber(def.currency ?? 0, Number.MAX_SAFE_INTEGER);
  if (currency === null) return { error: 'its currency amount is not a whole number' };
  if (currency > cap) return { error: `its currency (${currency}) is above the cap of ${cap}` };
  if (wholeNumber(def.maxUses ?? 0, Number.MAX_SAFE_INTEGER) === null) return { error: 'its max uses is not a whole number' };
  const items = cleanItems(def.items);
  if (currency === 0 && items.length === 0) return { error: 'it has no reward set' };
  return { reward: { currency, items } };
}

export function maxUsesOf(def) {
  const n = wholeNumber(def.maxUses ?? 0, Number.MAX_SAFE_INTEGER);
  return n === null ? 0 : n;
}

export function isExpired(def, nowMs) {
  return def.expiresAt !== null && def.expiresAt !== undefined && Number(def.expiresAt) < nowMs;
}

export async function createCode(gameServerId, moduleId, def) {
  try {
    await takaro.variable.variableControllerCreate({ key: defKey(def.code), value: JSON.stringify(def), gameServerId, moduleId });
    return true;
  } catch (err) {
    if (httpStatus(err) === 409) return false;
    throw err;
  }
}

/** Deletes a chat-made code, its disabled flag and its counter. Redemptions stay as the log. False when the code itself could not be deleted. */
export async function deleteCode(gameServerId, moduleId, def) {
  if (!(await deleteRow(def.row))) return false;
  await deleteRow(def.offRow);
  await deleteRow(await findOne(gameServerId, moduleId, usesKey(def.code, def.id)));
  return true;
}

export async function setDisabled(gameServerId, moduleId, def, disabled) {
  if (disabled && !def.offRow) {
    try {
      await takaro.variable.variableControllerCreate({ key: offKey(def.code), value: '1', gameServerId, moduleId });
    } catch (err) {
      if (httpStatus(err) !== 409) throw err;
    }
  }
  if (!disabled && def.offRow) await deleteRow(def.offRow);
}

export async function usesOf(gameServerId, moduleId, def) {
  const row = await findOne(gameServerId, moduleId, usesKey(def.code, def.id));
  return row ? Number(row.value) || 0 : 0;
}

// ---------- redeem gates (atomic) ----------

/**
 * The once-per-player gate: the claim key is unique per (server, module, player), so of two redeems at
 * the same time only one creates it. Returns the claim row id, or null when this player already has it.
 */
export async function claimForPlayer(gameServerId, moduleId, def, player, nowMs, reward) {
  try {
    const res = await takaro.variable.variableControllerCreate({
      key: claimKey(def.code, def.id),
      value: JSON.stringify({ code: def.code, at: nowMs, name: player.name, currency: reward.currency, items: reward.items }),
      gameServerId,
      moduleId,
      playerId: player.id,
    });
    return res.data.data.id;
  } catch (err) {
    if (httpStatus(err) === 409) return null;
    throw err;
  }
}

export async function releaseClaim(claimId) {
  try {
    await takaro.variable.variableControllerDelete(claimId);
    return true;
  } catch (err) {
    console.error(`promo-codes: could not release claim ${claimId}: ${err}`);
    return false;
  }
}

/** Saves the delivery result on the claim (best effort: the reward was already given). */
export async function noteOnClaim(claimId, value) {
  try {
    await takaro.variable.variableControllerUpdate(claimId, { value: JSON.stringify(value) });
  } catch (err) {
    console.error(`promo-codes: could not update claim ${claimId}: ${err}`);
  }
}

/**
 * The max-uses gate: an atomic +1 on the counter. Only callers who see a value within the limit win;
 * the others take their +1 back. Returns true when a use was taken.
 */
export async function takeUse(gameServerId, moduleId, def, maxUses) {
  const res = await takaro.variable.variableControllerIncrement({ key: usesKey(def.code, def.id), amount: 1, gameServerId, moduleId });
  const value = Number(res.data.data.value);
  if (maxUses > 0 && !(value <= maxUses)) {
    await giveUseBack(gameServerId, moduleId, def);
    return false;
  }
  return true;
}

export async function giveUseBack(gameServerId, moduleId, def) {
  try {
    await takaro.variable.variableControllerIncrement({ key: usesKey(def.code, def.id), amount: -1, gameServerId, moduleId });
  } catch (err) {
    console.error(`promo-codes: could not give back a use of ${def.code}: ${err}`);
  }
}

// ---------- wrong-code guard ----------

export async function wrongCount(gameServerId, moduleId, playerId) {
  const row = await findOne(gameServerId, moduleId, WRONG_KEY, playerId);
  return row ? Number(row.value) || 0 : 0;
}

export async function countWrong(gameServerId, moduleId, playerId, nowMs) {
  try {
    await takaro.variable.variableControllerIncrement({
      key: WRONG_KEY,
      amount: 1,
      gameServerId,
      moduleId,
      playerId,
      expiresAt: new Date(nowMs + HOUR_MS).toISOString(),
    });
  } catch (err) {
    console.error(`promo-codes: could not count a wrong code: ${err}`);
  }
}

// ---------- paying ----------

async function balanceOf(gameServerId, playerId) {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(gameServerId, playerId);
  return Number(res.data.data.currency) || 0;
}

/**
 * Pays currency. Returns true | false | 'unknown'. false only when the API refused the call (4xx): then
 * nothing was paid. On a timeout or 5xx the add may still have gone through, so the balance is read again:
 * a rise of at least the amount means paid, anything else is 'unknown' (the player may have spent coins
 * meanwhile, and "not paid" would then let the player redeem twice).
 */
export async function payCurrency(gameServerId, playerId, amount) {
  let before = null;
  try {
    before = await balanceOf(gameServerId, playerId);
  } catch (err) {
    console.error(`promo-codes: could not read balance of ${playerId}: ${err}`);
  }
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(gameServerId, playerId, { currency: amount });
    return true;
  } catch (err) {
    console.error(`promo-codes: add currency to ${playerId} failed: ${err}`);
    const status = httpStatus(err);
    if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) return false;
    if (before === null) return 'unknown';
    try {
      return (await balanceOf(gameServerId, playerId)) >= before + amount ? true : 'unknown';
    } catch {
      return 'unknown';
    }
  }
}

/**
 * Gives items one by one (sequential: the sandbox caps parallel requests). Returns { failed, unclear }:
 * failed = the API answered with an error (not given, safe to try again); unclear = no answer (timeout,
 * network), so the item may have arrived and is not tried again (that could give it twice).
 */
export async function giveItems(gameServerId, playerId, items) {
  const failed = [];
  const unclear = [];
  for (const item of items) {
    try {
      await takaro.gameserver.gameServerControllerGiveItem(gameServerId, playerId, {
        name: item.item,
        amount: item.amount,
        quality: item.quality ?? '',
      });
    } catch (err) {
      console.error(`promo-codes: give ${item.amount}x ${item.item} to ${playerId} failed: ${err}`);
      if (httpStatus(err)) failed.push(item);
      else unclear.push(item);
    }
  }
  return { failed, unclear };
}

export async function queueItems(gameServerId, moduleId, playerId, items, tag, attempts = 0) {
  try {
    await takaro.variable.variableControllerCreate({
      key: `${PENDING_PREFIX}${tag}`,
      value: JSON.stringify({ items, attempts }),
      gameServerId,
      moduleId,
      playerId,
    });
    return true;
  } catch (err) {
    console.error(`promo-codes: could not queue ${items.length} item(s) for ${playerId}: ${err}`);
    return false;
  }
}

/**
 * Gives queued items to a player who just joined. Each row is deleted BEFORE its items are given: the
 * delete succeeds only once, so two join hooks at the same time cannot both deliver it.
 * Returns { delivered, requeued, dropped } (dropped also counts items whose delivery is unclear).
 */
export async function deliverPending(gameServerId, moduleId, playerId, nowMs) {
  const rows = (
    await searchAll({ filters: { gameServerId: [gameServerId], moduleId: [moduleId], playerId: [playerId] }, search: { key: [PENDING_PREFIX] } })
  ).filter((row) => row.key.startsWith(PENDING_PREFIX));
  const result = { delivered: 0, requeued: 0, dropped: 0 };
  for (const row of rows) {
    const value = parseJson(row.value, {});
    const items = cleanItems(value.items);
    try {
      await takaro.variable.variableControllerDelete(row.id);
    } catch (err) {
      if (httpStatus(err) !== 404) console.error(`promo-codes: could not take queue row ${row.id}: ${err}`);
      continue;
    }
    if (items.length === 0) continue;
    const { failed, unclear } = await giveItems(gameServerId, playerId, items);
    result.delivered += items.length - failed.length - unclear.length;
    result.dropped += unclear.length;
    if (failed.length === 0) continue;
    const attempts = (Number(value.attempts) || 0) + 1;
    if (attempts >= MAX_PENDING_ATTEMPTS) {
      console.error(`promo-codes: gave up on ${failed.length} item(s) for ${playerId} after ${attempts} tries: ${JSON.stringify(failed)}`);
      result.dropped += failed.length;
    } else if (await queueItems(gameServerId, moduleId, playerId, failed, `${row.id}_${nowMs}`, attempts)) {
      result.requeued += failed.length;
    } else {
      result.dropped += failed.length;
    }
  }
  return result;
}

// ---------- texts ----------

async function itemName(id) {
  if (!UUID_RE.test(id)) return id;
  try {
    return (await takaro.item.itemControllerFindOne(id)).data.data.name || id;
  } catch {
    return id;
  }
}

/** "500 coins, 2x Medkit" */
export async function describeReward(reward, currencyName) {
  const parts = [];
  if (reward.currency > 0) parts.push(`${reward.currency} ${currencyName}`);
  for (const item of reward.items) parts.push(`${item.amount}x ${await itemName(item.item)}`);
  return parts.join(', ') || 'nothing';
}

export function usesText(def, used) {
  const max = maxUsesOf(def);
  return max > 0 ? `${Math.max(0, max - used)}/${max} uses left` : `${used} used, no limit`;
}

export function expiryText(def, nowMs) {
  if (def.expiresAt === null || def.expiresAt === undefined) return 'never expires';
  if (isExpired(def, nowMs)) return 'expired';
  return `expires in ${formatLeft(Number(def.expiresAt) - nowMs)}`;
}

/** Redemptions, newest first: for one code version, or for all codes. */
export async function redemptions(gameServerId, moduleId, def) {
  const body = def
    ? { filters: { key: [claimKey(def.code, def.id)], gameServerId: [gameServerId], moduleId: [moduleId] } }
    : { filters: { gameServerId: [gameServerId], moduleId: [moduleId] }, search: { key: [CLAIM_PREFIX] } };
  const rows = (await searchAll(body)).filter((row) => row.key.startsWith(CLAIM_PREFIX) && row.playerId);
  return rows
    .map((row) => {
      const value = parseJson(row.value, {});
      return {
        code: value.code || row.key.split(':')[1],
        at: Number(value.at) || Date.parse(row.createdAt) || 0,
        name: value.name || row.playerId,
        currency: Number(value.currency) || 0,
        itemsFailed: Number(value.itemsFailed) || 0,
        itemsUnclear: Number(value.itemsUnclear) || 0,
        payUnknown: Boolean(value.payUnknown),
      };
    })
    .sort((a, b) => b.at - a.at);
}

export const DAY = DAY_MS;
