import { data, takaro, checkPermission } from '@takaro/helpers';

export const KEYS = {
  spawn: 'critterspawn',
  tickPrefix: 'crittertick:',
  spawnLock: 'critterspawnlock',
  dex: 'critterdex',
  claimPrefix: 'critterclaim:',
  countPrefix: 'crittercount:',
  cooldown: 'crittercooldown',
};

export const PERMS = {
  play: 'CHAT_CRITTERS_PLAY',
  sellBonus: 'CHAT_CRITTERS_SELL_BONUS',
  admin: 'CHAT_CRITTERS_ADMIN',
};

const MAX_SELL_VALUE = 1000000000;
const MAX_SELL_BONUS_PERCENT = 100;
const PAGE_SIZE = 100;
const DAY_MS = 24 * 3600 * 1000;
const SPAWN_LOCK_MS = 30000;

// ─── Context ────────────────────────────────────────────────────────────────

export function ctx() {
  return {
    gameServerId: data.gameServerId,
    moduleId: data.module.moduleId,
    config: data.module.userConfig || {},
  };
}

export async function getSetting(key, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, data.gameServerId);
    return res.data.data.value ?? fallback;
  } catch {
    console.log(`chat-critters: could not read setting ${key}, using ${fallback}`);
    return fallback;
  }
}

export async function textContext() {
  const prefix = await getSetting('commandPrefix', '/');
  const currency = await getSetting('currencyName', 'coins');
  return { prefix, currency };
}

export function hasPerm(pog, code) {
  return Boolean(pog && checkPermission(pog, code));
}

// ─── Names ──────────────────────────────────────────────────────────────────

/** "Puddle Pup!" -> "puddlepup". Case, spaces, accents and punctuation never matter. */
export function norm(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** Everything after the command word. Text arguments only hold the first word, so read the chat line. */
export function restOfLine(prefix, parsedArg) {
  const raw = String(data.chatMessage?.msg ?? '').trim();
  if (raw.startsWith(prefix)) {
    const afterPrefix = raw.slice(prefix.length).trim();
    const space = afterPrefix.search(/\s/);
    if (space > 0) return afterPrefix.slice(space).trim();
    return '';
  }
  return String(parsedArg ?? '').trim();
}

export function fill(template, values) {
  return String(template || '')
    .replace(/\{(\w+)\}/g, (match, key) => (values[key] !== undefined ? String(values[key]) : match))
    .replace(/[\r\n]+/g, ' ');
}

/** Config text that is shown in game chat: no control characters, line breaks or emoji (7D2D cannot show them). */
export function chatSafe(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\p{Extended_Pictographic}\u{10000}-\u{10FFFF}\uFE0E\uFE0F\u200D]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when an API error means the request was clearly refused (4xx), so nothing was written.
 * Timeouts, network errors and 5xx may still have been applied by the server.
 */
export function clearlyRejected(err) {
  const status = Number(err?.response?.status ?? err?.status);
  return Number.isFinite(status) && status >= 400 && status < 500;
}

// ─── Variables ──────────────────────────────────────────────────────────────

async function findRow(key, playerId) {
  const { gameServerId, moduleId } = ctx();
  const filters = { key: [key], gameServerId: [gameServerId], moduleId: [moduleId] };
  if (playerId) filters.playerId = [playerId];
  const res = await takaro.variable.variableControllerSearch({ filters });
  return res.data.data.find((row) => (playerId ? row.playerId === playerId : !row.playerId)) ?? null;
}

function parse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function getVar(key, playerId) {
  const row = await findRow(key, playerId);
  return row ? { row, value: parse(row.value) } : { row: null, value: null };
}

export async function setVar(key, value, { playerId, expiresAt } = {}) {
  const { gameServerId, moduleId } = ctx();
  const serialized = JSON.stringify(value);
  const row = await findRow(key, playerId);
  if (row) {
    const body = { value: serialized };
    if (expiresAt) body.expiresAt = expiresAt;
    await takaro.variable.variableControllerUpdate(row.id, body);
    return;
  }
  const body = { key, value: serialized, gameServerId, moduleId };
  if (playerId) body.playerId = playerId;
  if (expiresAt) body.expiresAt = expiresAt;
  await takaro.variable.variableControllerCreate(body);
}

export async function deleteRow(row) {
  if (!row) return;
  try {
    await takaro.variable.variableControllerDelete(row.id);
  } catch (err) {
    console.log(`chat-critters: could not delete variable ${row.key}: ${err?.message ?? err}`);
  }
}

/** Atomic add. Returns the new integer value and the row. */
export async function increment(key, amount, { playerId, expiresAt } = {}) {
  const { gameServerId, moduleId } = ctx();
  const body = { key, amount, gameServerId, moduleId };
  if (playerId) body.playerId = playerId;
  if (expiresAt) body.expiresAt = expiresAt;
  const res = await takaro.variable.variableControllerIncrement(body);
  return { value: Number(res.data.data.value), row: res.data.data };
}

/** Every row of this installation whose key starts with `prefix` (optionally of one player). */
export async function rowsWithPrefix(prefix, playerId) {
  const { gameServerId, moduleId } = ctx();
  const filters = { gameServerId: [gameServerId], moduleId: [moduleId] };
  if (playerId) filters.playerId = [playerId];
  const all = [];
  for (let page = 0; page < 100; page++) {
    const res = await takaro.variable.variableControllerSearch({ filters, search: { key: [prefix] }, limit: PAGE_SIZE, page });
    const rows = res.data.data;
    all.push(...rows.filter((row) => String(row.key).startsWith(prefix)));
    if (rows.length < PAGE_SIZE) break;
  }
  return all;
}

// ─── Catalog ────────────────────────────────────────────────────────────────

/** Configured rarities, keyed by normalized name: { name, weight, sellValue }. */
export function rarityMap(config) {
  const map = new Map();
  for (const r of config.rarities || []) {
    if (!r || !norm(r.name)) continue;
    const weight = Number(r.weight);
    const sell = Math.floor(Number(r.sellValue));
    map.set(norm(r.name), {
      name: chatSafe(r.name) || String(r.name),
      weight: Number.isFinite(weight) && weight > 0 ? weight : 0,
      sellValue: Number.isFinite(sell) && sell > 0 ? Math.min(sell, MAX_SELL_VALUE) : 0,
    });
  }
  return map;
}

/** "MM-DD" -> number MMDD, or null when invalid. */
function mmdd(value) {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(value ?? '').trim());
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return month * 100 + day;
}

/** Today's month/day as MMDD in the server's local time (UTC + utcOffsetHours). */
export function todayMmdd(config, nowMs = Date.now()) {
  const local = new Date(nowMs + (Number(config.utcOffsetHours) || 0) * 3600000);
  return (local.getUTCMonth() + 1) * 100 + local.getUTCDate();
}

/** True when today is inside the set's from..to range. A range may wrap the new year (12-20 to 01-05). */
export function setActive(set, today) {
  const from = mmdd(set?.from);
  const to = mmdd(set?.to);
  if (from === null || to === null) return false;
  if (from <= to) return today >= from && today <= to;
  return today >= from || today <= to;
}

function cleanCritters(list, rarities, source) {
  const out = [];
  for (const c of list || []) {
    const key = norm(c?.name);
    const rarity = rarities.get(norm(c?.rarity));
    if (!key || !rarity) continue;
    out.push({ key, name: chatSafe(c.name) || key, rarity: rarity.name, source });
  }
  return out;
}

/** Every critter the config knows (base + every seasonal set), keyed by normalized name. First entry wins. */
export function fullCatalog(config) {
  const rarities = rarityMap(config);
  const map = new Map();
  const all = [
    ...cleanCritters(config.critters, rarities, 'base'),
    ...(config.seasonalSets || []).flatMap((set) => cleanCritters(set?.critters, rarities, set?.name || 'seasonal')),
  ];
  for (const c of all) if (!map.has(c.key)) map.set(c.key, c);
  return map;
}

export function weightedPick(entries, weightOf) {
  const weighted = entries.map((entry) => ({ entry, weight: Math.max(0, Number(weightOf(entry)) || 0) }));
  const total = weighted.reduce((sum, w) => sum + w.weight, 0);
  if (total <= 0) return null;
  let roll = Math.random() * total;
  for (const w of weighted) {
    if (w.weight <= 0) continue;
    if (roll < w.weight) return w.entry;
    roll -= w.weight;
  }
  return weighted.filter((w) => w.weight > 0).pop().entry;
}

/** Rarity first (by weight, among rarities that have critters), then a random critter of that rarity. */
function pickFrom(pool, rarities) {
  const byRarity = new Map();
  for (const c of pool) {
    const k = norm(c.rarity);
    if (!byRarity.has(k)) byRarity.set(k, []);
    byRarity.get(k).push(c);
  }
  const rarity = weightedPick([...byRarity.keys()], (k) => rarities.get(k)?.weight ?? 0);
  if (!rarity) return null;
  const list = byRarity.get(rarity);
  return list[Math.min(list.length - 1, Math.floor(Math.random() * list.length))];
}

/**
 * Picks the next critter. Active seasonal sets are mixed in; with a set's boostPercent, that share of
 * spawns comes from the active seasonal critters only.
 */
export function pickCritter(config, nowMs = Date.now()) {
  const rarities = rarityMap(config);
  const today = todayMmdd(config, nowMs);
  const base = cleanCritters(config.critters, rarities, 'base');
  const activeSets = (config.seasonalSets || []).filter((set) => setActive(set, today));
  const seasonal = activeSets.flatMap((set) => cleanCritters(set.critters, rarities, set.name || 'seasonal'));
  const boost = Math.min(100, Math.max(0, ...activeSets.map((set) => Number(set.boostPercent) || 0), 0));

  if (seasonal.length > 0 && boost > 0 && Math.random() * 100 < boost) {
    const pick = pickFrom(seasonal, rarities);
    if (pick) return pick;
  }
  const seen = new Set();
  const pool = [...base, ...seasonal].filter((c) => (seen.has(c.key) ? false : seen.add(c.key)));
  return pickFrom(pool, rarities);
}

/** Name and rarity of a critter key: current config first, then the dex of everything that ever spawned. */
export async function describeCritter(config, key, dex) {
  const known = fullCatalog(config).get(key);
  if (known) return known;
  const book = dex ?? (await getVar(KEYS.dex)).value ?? {};
  if (book[key]) return { key, name: book[key].name, rarity: book[key].rarity, source: 'dex' };
  return { key, name: key, rarity: null, source: 'unknown' };
}

export function sellValueOf(config, rarityName) {
  return rarityMap(config).get(norm(rarityName))?.sellValue ?? 0;
}

/** VIP bonus percent from the permission count, clamped to 0..100. */
export function sellBonusPercent(pog) {
  const perm = pog ? checkPermission(pog, PERMS.sellBonus) : null;
  if (!perm) return 0;
  const count = Math.floor(Number(perm.count));
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(MAX_SELL_BONUS_PERCENT, count);
}

// ─── Spawns ─────────────────────────────────────────────────────────────────

export async function getSpawn() {
  const { row, value } = await getVar(KEYS.spawn);
  if (!row || !value || !value.id) return { row, spawn: null };
  return { row, spawn: value };
}

export function spawnExpired(spawn, nowMs = Date.now()) {
  return new Date(spawn.expiresAt).getTime() <= nowMs;
}

/**
 * Writes a new spawn, records it in the dex and announces it. Returns null when another spawn (cron or admin)
 * is being started at the same moment: a shared atomic lock lets only one through.
 */
export async function startSpawn(critter, nowMs = Date.now()) {
  const { config } = ctx();
  const lock = await increment(KEYS.spawnLock, 1, { expiresAt: new Date(nowMs + SPAWN_LOCK_MS).toISOString() });
  if (lock.value !== 1) {
    console.log('chat-critters: another spawn is being started right now, skipping');
    return null;
  }
  const minutes = Math.max(1, Number(config.despawnMinutes) || 4);
  const spawn = {
    id: `${nowMs}-${Math.floor(Math.random() * 1e9)}`,
    key: critter.key,
    name: critter.name,
    rarity: critter.rarity,
    spawnedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + minutes * 60000).toISOString(),
  };
  await setVar(KEYS.spawn, spawn, { expiresAt: new Date(nowMs + DAY_MS).toISOString() });

  const { prefix } = await textContext();
  await broadcast(fill(config.spawnMessage, { critter: critter.name, rarity: critter.rarity, prefix, minutes }));

  // The dex is only a name cache for critters removed from the config later: never let it break a spawn.
  try {
    const { value: dex } = await getVar(KEYS.dex);
    const book = dex && typeof dex === 'object' ? dex : {};
    if (!book[critter.key] || book[critter.key].rarity !== critter.rarity || book[critter.key].name !== critter.name) {
      book[critter.key] = { name: critter.name, rarity: critter.rarity };
      await setVar(KEYS.dex, book);
    }
  } catch (err) {
    console.error(`chat-critters: could not update the dex: ${err?.message ?? err}`);
  }
  return spawn;
}

// ─── Players / chat ─────────────────────────────────────────────────────────

export async function onlineCount() {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
    filters: { gameServerId: [data.gameServerId], online: [true] },
    limit: PAGE_SIZE,
  });
  return res.data.data.length;
}

/**
 * True when a player chatted on this server since `sinceMs`. Reads the event log once per spawn check
 * instead of running a hook on every chat message. If the event log cannot be read, assume chat is active.
 */
export async function chattedSince(sinceMs) {
  try {
    const res = await takaro.event.eventControllerSearch({
      filters: { eventName: ['chat-message'], gameserverId: [data.gameServerId] },
      greaterThan: { createdAt: new Date(sinceMs).toISOString() },
      sortBy: 'createdAt',
      sortDirection: 'desc',
      limit: 50,
    });
    return res.data.data.some((event) => Boolean(event.playerId));
  } catch (err) {
    console.error(`chat-critters: could not read chat events, assuming chat is active: ${err?.message ?? err}`);
    return true;
  }
}

/**
 * Ends a spawn for good: takes its claim gate so a catch that is still running can no longer win it.
 * Returns true when this caller took the gate (nobody caught it), false when a catch got there first.
 */
export async function closeSpawn(spawn, nowMs = Date.now()) {
  const gate = await increment(`${KEYS.claimPrefix}${spawn.id}`, 1, { expiresAt: new Date(nowMs + DAY_MS).toISOString() });
  return gate.value === 1;
}

export async function playerName(playerId) {
  try {
    const res = await takaro.player.playerControllerGetOne(playerId);
    return res.data.data.name;
  } catch {
    return 'Someone';
  }
}

export async function broadcast(message) {
  if (!message) return;
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, { message });
  } catch (err) {
    console.error(`chat-critters: broadcast failed: ${err?.message ?? err}`);
  }
}

/** One message per line (7D2D shows no line breaks). */
export async function pmLines(pog, lines) {
  for (const line of lines) {
    if (!line) continue;
    try {
      await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, {
        message: line,
        opts: { recipient: { gameId: pog.gameId } },
      });
    } catch (err) {
      console.error(`chat-critters: pm failed: ${err?.message ?? err}`);
    }
  }
}

/** Lines of "A, B, C" with at most `perLine` entries each. */
export function chunk(entries, perLine) {
  const lines = [];
  for (let i = 0; i < entries.length; i += perLine) lines.push(entries.slice(i, i + perLine).join(', '));
  return lines;
}

/** Map critterKey -> count (> 0 only) for one player. */
export async function collectionOf(playerId) {
  const rows = await rowsWithPrefix(KEYS.countPrefix, playerId);
  const counts = new Map();
  for (const row of rows) {
    if (row.playerId !== playerId) continue;
    const n = Math.floor(Number(row.value));
    if (Number.isFinite(n) && n > 0) counts.set(row.key.slice(KEYS.countPrefix.length), n);
  }
  return counts;
}
