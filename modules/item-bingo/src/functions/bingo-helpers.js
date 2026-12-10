import { takaro, data, checkPermission, TakaroUserError } from '@takaro/helpers';

// ---- keys ------------------------------------------------------------------------------------
// Server rows
export const ROUND_KEY = 'bingo_round'; // { id, startedAt, endsAt, listName, pool: [{ code, name }], need, removeCommand, endedAt? }
const LAST_KEY = 'bingo_last'; // { id, endedAt, stopped, placesTotal }: the round that ended last (break between auto rounds, winners)
const START_LOCK_KEY = 'bingo_start_lock'; // one start at a time (admin command and cron)
const placesKey = (id) => `bingo_places:${id}`; // counter: the n-th line finisher gets place n
const endKey = (id) => `bingo_end:${id}`; // a round ends (and is announced) once
// Player rows
const cardKey = (id) => `bingo_card:${id}`; // { items: [code x9], names: [x9], marks: [bool x9] }
const lineGateKey = (id) => `bingo_line:${id}`; // a player takes at most one place per round
const fullGateKey = (id) => `bingo_full:${id}`; // a player gets the full-card bonus at most once
const winKey = (id) => `bingo_win:${id}`; // { place, name, at }
const fullWinKey = (id) => `bingo_fullwin:${id}`; // { name, at }
const takeGateKey = (id, idx) => `bingo_take:${id}:${idx}`; // consume mode: one removal per square
const tookKey = (id, idx) => `bingo_took:${id}:${idx}`; // consume mode: the items of this square were taken
const partKey = (id, idx) => `bingo_part:${id}:${idx}`; // consume mode: counter of items taken by partial removals
const PENDING_PREFIX = 'bingo_pending:';
const pendingKey = (id, kind) => `${PENDING_PREFIX}${id}:${kind}`; // a prize (part) that could not be paid yet
const retryKey = (rowId) => `bingo_retry:${rowId}`; // one retry of a pending prize at a time
export const TOTAL_KEY = 'bingo_wins_total'; // counter: places won, all rounds (leaderboard)

export const MANAGE_PERMISSION = 'ITEM_BINGO_MANAGE';
export const GAME_LISTS = ['sevenDaysToDie', 'rust', 'minecraft', 'simulator', 'custom'];
const LIST_LABELS = {
  sevenDaysToDie: '7 Days to Die',
  rust: 'Rust',
  minecraft: 'Minecraft',
  simulator: 'Simulator',
  custom: 'custom',
};

const MIN_MS = 60000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;
// Round rows (cards, gates, winners) are kept this long after the round ends, for winners and retries.
const KEEP_MS = 30 * DAY_MS;
const PAGE_SIZE = 100;
// Consume mode: after an unclear removal (timeout) the square is not tried again for this long.
const UNSURE_MS = 15 * MIN_MS;
export const CARD_SIZE = 9;
// The 8 bingo lines of a 3x3 card: 3 rows, 3 columns, 2 diagonals.
export const LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

// ---- small helpers ---------------------------------------------------------------------------

export function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** A whole number in [min, max]; `fallback` when the value is missing or not a number. `0` stays `0`. */
export function clampInt(value, min, max, fallback) {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function httpStatus(err) {
  const status = err?.status ?? err?.response?.status;
  if (status) return Number(status);
  const match = /status code (\d{3})/.exec(String(err?.message ?? ''));
  return match ? Number(match[1]) : null;
}

function errText(err) {
  return err?.response?.data?.meta?.error?.message ?? err?.message ?? String(err);
}

/** One chat line: no line breaks (7D2D shows a line break as text). */
export function oneLine(text) {
  return String(text).replace(/[\r\n]+/g, ' ').trim();
}

export function formatDuration(ms) {
  const totalMinutes = Math.max(1, Math.ceil(ms / MIN_MS));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes && !days) parts.push(`${minutes}m`);
  return parts.join(' ') || '1m';
}

// ---- settings, messages ----------------------------------------------------------------------

export async function getSetting(key, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, data.gameServerId);
    return res.data.data.value ?? fallback;
  } catch (err) {
    console.log(`item-bingo: could not read setting ${key}: ${errText(err)}`);
    return fallback;
  }
}

export async function loadTexts() {
  const prefix = await getSetting('commandPrefix', '/');
  const currencyName = await getSetting('currencyName', 'coins');
  return { prefix, currencyName };
}

export async function pmTo(gameId, message) {
  if (!gameId) return;
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, {
      message: oneLine(message),
      opts: { recipient: { gameId } },
    });
  } catch (err) {
    console.log(`item-bingo: could not PM ${gameId}: ${errText(err)}`);
  }
}

export async function broadcast(message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, { message: oneLine(message) });
  } catch (err) {
    console.log(`item-bingo: could not broadcast: ${errText(err)}`);
  }
}

export function isManager(pog) {
  return Boolean(pog && checkPermission(pog, MANAGE_PERMISSION));
}

export function requireManager(pog) {
  if (!isManager(pog)) throw new TakaroUserError('Only staff can do that.');
}

// ---- config ----------------------------------------------------------------------------------

/** Config with every number clamped and every default filled in. */
export function readConfig(raw = data.module.userConfig ?? {}) {
  const prizes = (Array.isArray(raw.prizes) ? raw.prizes : []).slice(0, 10).map(cleanPrize);
  return {
    itemList: GAME_LISTS.includes(raw.itemList) ? raw.itemList : 'auto',
    games: raw.games ?? {},
    quantityPerSquare: clampInt(raw.quantityPerSquare, 1, 100000, 1),
    consumeItems: raw.consumeItems === true,
    ...compilePatterns(raw.removeSuccessPattern, raw.removeNonePattern),
    roundHours: clampInt(raw.roundHours, 1, 2160, 168),
    autoRounds: raw.autoRounds === true,
    breakHours: clampInt(raw.breakHours, 0, 2160, 0),
    prizes,
    endWhenAllPlacesWon: raw.endWhenAllPlacesWon !== false,
    fullCardBonus: cleanPrize(raw.fullCardBonus ?? {}),
  };
}

export const DEFAULT_SUCCESS_PATTERN = '^Removed (\\d+)';
export const DEFAULT_NONE_PATTERN = '^No items were found';

/**
 * The "remove worked" and "nothing to remove" regexes (case-sensitive, null = no check). A pattern that
 * does not compile sets removePatternError: consume mode then refuses to run.
 */
function compilePatterns(successRaw, noneRaw) {
  const out = { removeSuccess: null, removeNone: null, removePatternError: false };
  for (const [field, raw, fallback] of [
    ['removeSuccess', successRaw, DEFAULT_SUCCESS_PATTERN],
    ['removeNone', noneRaw, DEFAULT_NONE_PATTERN],
  ]) {
    const text = typeof raw === 'string' ? raw : fallback;
    if (!text) continue;
    try {
      out[field] = new RegExp(text);
    } catch (err) {
      console.error(`item-bingo: "${text}" is not a valid pattern: ${err?.message ?? err}`);
      out.removePatternError = true;
    }
  }
  return out;
}

/** Why consume mode cannot run with this config (and list), or null when it can. Read live, so staff can fix it mid-round. */
export function consumeProblem(cfg, listName) {
  if (!removeCommandFor(cfg, listName)) {
    return `'Take the items' is on, but the ${LIST_LABELS[listName] ?? listName} item list has no remove command.`;
  }
  if (cfg.removePatternError) return `'Take the items' is on, but a remove answer text is not a valid pattern.`;
  return null;
}

export function removeCommandFor(cfg, listName) {
  return String(cfg.games[listName]?.removeCommand ?? '').trim();
}

/** A 4xx that surely did nothing. 408 (timeout) and 429 (rate limit) may have gone through. */
function clearRefusal(status) {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

function cleanPrize(p) {
  const items = (Array.isArray(p?.items) ? p.items : [])
    .filter((i) => i && typeof i.item === 'string' && i.item.trim())
    .slice(0, 10)
    .map((i) => ({ item: i.item.trim(), amount: clampInt(i.amount, 1, 100000, 1), quality: String(i.quality ?? '') }));
  return { currency: clampInt(p?.currency, 0, 1000000000, 0), items };
}

export function prizeIsEmpty(prize) {
  return !prize || (prize.currency <= 0 && prize.items.length === 0);
}

export function prizeText(prize, currencyName) {
  const parts = [];
  if (prize.currency > 0) parts.push(`${prize.currency.toLocaleString('en-US')} ${currencyName}`);
  for (const i of prize.items) parts.push(`${i.amount}x ${shortName(i.item)}`);
  return parts.length ? parts.join(' + ') : 'glory';
}

// ---- items -----------------------------------------------------------------------------------

/** "minecraft:oak_log" -> "oak_log"; codes without a namespace stay as they are. Lowercase. */
export function bareCode(code) {
  const s = String(code ?? '').toLowerCase();
  const idx = s.lastIndexOf(':');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

export function sameItem(a, b) {
  const x = String(a ?? '').toLowerCase();
  const y = String(b ?? '').toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  // "oak_log" = "minecraft:oak_log", but "modA:ingot" is not "modB:ingot".
  return (!x.includes(':') || !y.includes(':')) && bareCode(x) === bareCode(y);
}

/** A readable name from an item code, when the game's item list has no name: "resourceScrapIron" -> "Resource Scrap Iron". */
export function shortName(code) {
  const bare = String(code ?? '').replace(/^.*:/, '');
  const spaced = bare
    .replace(/[._-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();
  return spaced.replace(/\b\w/g, (c) => c.toUpperCase()) || String(code);
}

function listCodes(cfg, listName) {
  const entry = cfg.games[listName] ?? {};
  const seen = new Set();
  const out = [];
  for (const code of Array.isArray(entry.items) ? entry.items : []) {
    if (typeof code !== 'string' || !code.trim()) continue;
    const key = code.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(code.trim());
  }
  return out;
}

/**
 * Looks the codes up in this server's item catalog. Returns { pool: [{ code, name }], known }:
 * known=false when the catalog could not be read or holds none of them (then every code is used as is).
 */
async function resolveItems(codes) {
  if (!codes.length) return { pool: [], known: false };
  const wanted = [...new Set(codes.flatMap((c) => [c, bareCode(c)]))];
  const found = [];
  try {
    for (let i = 0; i < wanted.length; i += 50) {
      const res = await takaro.item.itemControllerSearch({
        filters: { gameserverId: [data.gameServerId], code: wanted.slice(i, i + 50) },
        limit: PAGE_SIZE,
      });
      found.push(...(res.data.data ?? []));
    }
  } catch (err) {
    console.log(`item-bingo: could not read the item list of this server: ${errText(err)}`);
    const raw = [];
    for (const code of codes) if (!raw.some((p) => sameItem(p.code, code))) raw.push({ code, name: shortName(code) });
    return { pool: raw, known: false };
  }
  const pool = [];
  for (const code of codes) {
    const item = found.find((f) => String(f.code).toLowerCase() === code.toLowerCase()) ?? found.find((f) => sameItem(f.code, code));
    // "oak_log" and "minecraft:oak_log" are one item: it may only be on a card once.
    if (item && !pool.some((p) => sameItem(p.code, item.code))) pool.push({ code: item.code, name: item.name || shortName(item.code) });
  }
  if (!pool.length) {
    const raw = [];
    for (const code of codes) if (!raw.some((p) => sameItem(p.code, code))) raw.push({ code, name: shortName(code) });
    return { pool: raw, known: false };
  }
  const missing = codes.filter((c) => !pool.some((p) => sameItem(p.code, c)));
  if (missing.length) console.log(`item-bingo: not in this server's item list, skipped: ${missing.join(', ')}`);
  return { pool, known: true };
}

async function gameType() {
  try {
    const res = await takaro.gameserver.gameServerControllerGetOne(data.gameServerId);
    return String(res.data.data.type ?? '');
  } catch (err) {
    console.log(`item-bingo: could not read the game type: ${errText(err)}`);
    return '';
  }
}

function listForType(type) {
  switch (type) {
    case 'SEVENDAYSTODIE':
      return 'sevenDaysToDie';
    case 'RUST':
      return 'rust';
    case 'MINECRAFT':
      return 'minecraft';
    default:
      return null;
  }
}

/**
 * The item pool for a new round. itemList "auto": the custom list when it has items, else the list of
 * this game type, else (generic connectors) the list with the most items in this server's item catalog.
 * Throws a TakaroUserError the admin can act on when there are fewer than 9 items.
 */
export async function choosePool(cfg) {
  let listName = cfg.itemList;
  let resolved = null;
  if (listName === 'auto') {
    if (listCodes(cfg, 'custom').length) listName = 'custom';
    else listName = listForType(await gameType());
    if (!listName) {
      let best = null;
      for (const name of GAME_LISTS.filter((n) => n !== 'custom')) {
        const r = await resolveItems(listCodes(cfg, name));
        if (r.known && (!best || r.pool.length > best.r.pool.length)) best = { name, r };
      }
      if (!best) {
        throw new TakaroUserError(
          'Bingo could not tell which game this is: none of the item lists match this server. Pick one in the config (itemList) or fill the custom list.',
        );
      }
      listName = best.name;
      resolved = best.r;
    }
  }
  if (!resolved) resolved = await resolveItems(listCodes(cfg, listName));
  if (resolved.pool.length < CARD_SIZE) {
    throw new TakaroUserError(
      `The ${LIST_LABELS[listName]} item list has ${resolved.pool.length} usable items; a bingo card needs at least ${CARD_SIZE}. Add items in the module config.`,
    );
  }
  return { listName, pool: resolved.pool };
}

// ---- variables -------------------------------------------------------------------------------

function scope(playerId) {
  const s = { gameServerId: data.gameServerId, moduleId: data.module.moduleId };
  if (playerId) s.playerId = playerId;
  return s;
}

function live(row, now = Date.now()) {
  return Boolean(row) && (!row.expiresAt || new Date(row.expiresAt).getTime() > now);
}

/** Rows with one of `keys`, for one player or (playerId null) every player. */
async function searchRows(keys, playerId) {
  const filters = { key: keys, gameServerId: [data.gameServerId], moduleId: [data.module.moduleId] };
  if (playerId) filters.playerId = [playerId];
  const all = [];
  for (let page = 0; page < 100; page++) {
    const res = await takaro.variable.variableControllerSearch({ filters, limit: PAGE_SIZE, page });
    const rows = res.data.data ?? [];
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  return all.filter((r) => live(r));
}

/** One player's rows whose key starts with `prefix`, from every round. */
async function searchPrefix(prefix, playerId) {
  const filters = { gameServerId: [data.gameServerId], moduleId: [data.module.moduleId], playerId: [playerId] };
  const all = [];
  for (let page = 0; page < 100; page++) {
    const res = await takaro.variable.variableControllerSearch({ filters, search: { key: [prefix] }, limit: PAGE_SIZE, page });
    const rows = res.data.data ?? [];
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  return all.filter((r) => live(r) && r.key.startsWith(prefix));
}

async function findRow(key, playerId) {
  const rows = await searchRows([key], playerId);
  // Server rows have no player; a player-less search also finds player rows with this key.
  return rows.find((r) => (playerId ? r.playerId === playerId : !r.playerId)) ?? null;
}

async function deleteRow(row) {
  if (!row) return true;
  try {
    await takaro.variable.variableControllerDelete(row.id);
    return true;
  } catch (err) {
    console.log(`item-bingo: could not delete ${row.key}: ${errText(err)}`);
    return false;
  }
}

/** Atomic counter. Of several concurrent callers exactly one sees 1. Returns the row. */
async function increment(key, playerId, expiresAt) {
  const body = { key, amount: 1, ...scope(playerId) };
  if (expiresAt) body.expiresAt = expiresAt;
  const res = await takaro.variable.variableControllerIncrement(body);
  return res.data.data;
}

async function gate(key, playerId, expiresAt) {
  const row = await increment(key, playerId, expiresAt);
  return Number(row.value) === 1 ? row : null;
}

/** Creates the row, or updates it when it exists. */
async function putRow(key, playerId, value, expiresAt) {
  const existing = await findRow(key, playerId);
  if (existing) {
    await takaro.variable.variableControllerUpdate(existing.id, { value });
    return;
  }
  const body = { key, value, ...scope(playerId) };
  if (expiresAt) body.expiresAt = expiresAt;
  try {
    await takaro.variable.variableControllerCreate(body);
  } catch (err) {
    if (httpStatus(err) !== 409) throw err;
    const again = await findRow(key, playerId);
    if (!again) throw err;
    await takaro.variable.variableControllerUpdate(again.id, { value });
  }
}

function keepUntil(round) {
  return new Date(new Date(round.endsAt).getTime() + KEEP_MS).toISOString();
}

// ---- rounds ----------------------------------------------------------------------------------

/** The round row, or null. `round.active` is false after the end time or a stop. */
export async function loadRound(now = Date.now()) {
  const row = await findRow(ROUND_KEY, null);
  const round = row ? parseJson(row.value) : null;
  if (!round || !round.id) return null;
  round.row = row;
  round.active = !round.endedAt && new Date(round.endsAt).getTime() > now;
  round.overdue = !round.endedAt && !round.active;
  return round;
}

/** Staff stop between rounds: pause automatic rounds until staff start one. */
export async function pauseAutoRounds() {
  const last = (await loadLast()) ?? {};
  await putRow(LAST_KEY, null, JSON.stringify({ ...last, stopped: true }));
}

export async function loadLast() {
  const row = await findRow(LAST_KEY, null);
  return row ? parseJson(row.value) : null;
}

/**
 * Starts a round. Returns the round, or throws TakaroUserError (already running, busy, no items).
 * One start at a time: the admin command and the cron can run together.
 */
export async function startRound(cfg, hours, now = Date.now()) {
  const lock = await gate(START_LOCK_KEY, null, new Date(now + MIN_MS).toISOString());
  if (!lock) throw new TakaroUserError('A bingo round is being started right now. Try again in a minute.');
  try {
    const current = await loadRound(now);
    if (current?.overdue) await endRound(current, 'time is up');
    else if (current?.active) throw new TakaroUserError('A bingo round is already running. Stop it first.');
    const { listName, pool } = await choosePool(cfg);
    const problem = cfg.consumeItems ? consumeProblem(cfg, listName) : null;
    if (problem) throw new TakaroUserError(`${problem} Fix it, or turn 'Take the items' off.`);
    const round = {
      id: `${now.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
      startedAt: new Date(now).toISOString(),
      endsAt: new Date(now + hours * HOUR_MS).toISOString(),
      listName,
      pool,
      need: cfg.quantityPerSquare,
      consume: cfg.consumeItems,
      prizes: cfg.prizes,
      fullCardBonus: cfg.fullCardBonus,
      endWhenAllPlacesWon: cfg.endWhenAllPlacesWon,
    };
    await putRow(ROUND_KEY, null, JSON.stringify(round));
    return round;
  } finally {
    await deleteRow(lock);
  }
}

/** Ends a round once (stop, time up, all places won) and announces the winners. False when it had ended already. */
export async function endRound(round, reason, now = Date.now(), stopped = false) {
  const gateRow = await gate(endKey(round.id), null, keepUntil(round));
  if (!gateRow) return false;
  try {
    const fresh = await loadRound(now);
    if (fresh && fresh.id === round.id && !fresh.endedAt) {
      const { row, active, overdue, ...stored } = fresh;
      stored.endedAt = new Date(now).toISOString();
      // Versioned: a round started meanwhile (another row value) is never overwritten (409).
      try {
        await takaro.variable.variableControllerUpdate(row.id, { value: JSON.stringify(stored), version: row.version });
      } catch (err) {
        if (httpStatus(err) !== 409) throw err;
      }
    }
    // stopped: a staff stop pauses automatic rounds until staff start one again.
    await putRow(LAST_KEY, null, JSON.stringify({ id: round.id, endedAt: new Date(now).toISOString(), stopped, placesTotal: (round.prizes ?? []).length }));
  } catch (err) {
    // Not ended: free the gate so the next cron run or stop tries again.
    await deleteRow(gateRow);
    throw err;
  }
  const places = (await winnersOf(round.id, (round.prizes ?? []).length)).lines;
  const list = places.length ? places.map((w) => `${w.place}. ${w.name}`).join(', ') : 'nobody got a full line';
  await broadcast(`Item bingo is over (${reason}). Winners: ${list}.`);
  return true;
}

// ---- cards -----------------------------------------------------------------------------------

function shuffle(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** The player's card for this round; deals a new one the first time. Two parallel calls get the same card. */
export async function ensureCard(round, playerId) {
  const existing = await findRow(cardKey(round.id), playerId);
  if (existing) return { row: existing, card: parseJson(existing.value), fresh: false };
  const picked = shuffle(round.pool).slice(0, CARD_SIZE);
  const card = { items: picked.map((p) => p.code), names: picked.map((p) => p.name), marks: Array(CARD_SIZE).fill(false) };
  try {
    const res = await takaro.variable.variableControllerCreate({
      key: cardKey(round.id),
      value: JSON.stringify(card),
      expiresAt: keepUntil(round),
      ...scope(playerId),
    });
    return { row: res.data.data, card, fresh: true };
  } catch (err) {
    if (httpStatus(err) !== 409) throw err;
    const again = await findRow(cardKey(round.id), playerId);
    if (!again) throw err;
    return { row: again, card: parseJson(again.value), fresh: false };
  }
}

/**
 * Marks from the card plus, in consume mode, squares whose items were taken (those count even if a save
 * failed), and how many items of each open square were taken already by a partial removal.
 */
async function currentMarks(round, playerId, card) {
  const marks = card.marks.map(Boolean);
  const taken = Array(CARD_SIZE).fill(0);
  if (round.consume) {
    const took = card.items.map((_, i) => tookKey(round.id, i));
    const part = card.items.map((_, i) => partKey(round.id, i));
    for (const row of await searchRows([...took, ...part], playerId)) {
      if (row.playerId !== playerId) continue;
      if (took.includes(row.key)) marks[took.indexOf(row.key)] = true;
      else if (part.includes(row.key)) taken[part.indexOf(row.key)] = Math.max(0, Number(row.value) || 0);
    }
  }
  return { marks, taken };
}

/** Adds marks to the stored card (marks are only ever added). Versioned, so a parallel save is merged, not lost. */
async function saveMarks(round, playerId, marks) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const latest = await findRow(cardKey(round.id), playerId);
      if (!latest) return;
      const stored = parseJson(latest.value);
      if (stored.marks.every((m, i) => Boolean(m) || !marks[i])) return;
      stored.marks = stored.marks.map((m, i) => Boolean(m) || marks[i]);
      await takaro.variable.variableControllerUpdate(latest.id, { value: JSON.stringify(stored), version: latest.version });
      return;
    } catch (err) {
      if (httpStatus(err) === 409 && attempt < 2) continue;
      // The marks still count: consume-mode squares via their took rows, others on the next check.
      console.error(`item-bingo: could not save the card of ${playerId}: ${errText(err)}`);
      return;
    }
  }
}

/** Marks to show: the stored card plus consume-mode squares whose items were taken. */
export async function viewMarks(round, playerId, card) {
  try {
    return (await currentMarks(round, playerId, card)).marks;
  } catch (err) {
    console.log(`item-bingo: could not read taken squares: ${errText(err)}`);
    return card.marks.map(Boolean);
  }
}

export function completedLines(marks) {
  return LINES.filter((line) => line.every((i) => marks[i]));
}

/** Three chat lines, one per card row: "[X] Wood | [ ] Iron x5 | [ ] Nails". */
export function cardLines(card, marks, need) {
  const cell = (i) => {
    const name = String(card.names[i] ?? shortName(card.items[i])).slice(0, 18);
    return `[${marks[i] ? 'X' : ' '}] ${name}${need > 1 ? ` x${need}` : ''}`;
  };
  return [0, 1, 2].map((r) => [0, 1, 2].map((c) => cell(r * 3 + c)).join(' | '));
}

// ---- inventory -------------------------------------------------------------------------------

function fromInventoryAt(inv) {
  if (!inv || !inv.snapshotTime) return { known: false, items: [] };
  return { known: true, items: inv.items ?? [] };
}

/** The player's inventory from Takaro's tracking history. known=false when there is no snapshot. */
export async function readInventory(playerId) {
  const gameServerId = data.gameServerId;
  const tracking = takaro.tracking ?? {};
  // A couple of seconds back: the API refuses a moment in the future, and clocks drift.
  const at = new Date(Date.now() - 2000).toISOString();
  try {
    if (typeof tracking.trackingControllerGetInventoryAt === 'function') {
      return fromInventoryAt((await tracking.trackingControllerGetInventoryAt({ gameServerId, playerId, at })).data.data);
    }
    // A module runner can bundle an older API client than the API it talks to.
    if (takaro.axios && typeof takaro.axios.post === 'function') {
      const res = await takaro.axios.post('/tracking/inventory/at', { gameServerId, playerId, at });
      return fromInventoryAt(res.data?.data);
    }
    console.log('item-bingo: this Takaro version has no inventory tracking for modules');
  } catch (err) {
    console.log(`item-bingo: inventory not available: ${errText(err)}`);
  }
  return { known: false, items: [] };
}

export function heldAmount(inventory, code) {
  return inventory.items
    .filter((i) => sameItem(i.code, code) || i.itemId === code)
    .reduce((sum, i) => sum + (Number.isFinite(Number(i.quantity)) && Number(i.quantity) > 0 ? Number(i.quantity) : 0), 0);
}

/** A value for a console command: only letters, digits and _ . : - (a player name with spaces is quoted). */
export function safeArg(value) {
  const clean = String(value ?? '').replace(/[^\w .:-]/g, '').trim();
  return /\s/.test(clean) ? `"${clean}"` : clean;
}

/**
 * Takes `amount` of `code` with the round's console command.
 * Returns { status: 'ok' | 'failed' | 'partial' | 'unsure' | 'badname', removed }:
 *  failed  = surely nothing taken (the game or the API refused it): try again later.
 *  partial = the game took `removed` (< amount): count them, a later check takes the rest.
 *  unsure  = no clear answer (timeout, unexpected reply): maybe taken, so no second removal for a while.
 *  badname = the player's name cannot be put in the command safely (nothing sent).
 */
async function removeItems(template, pog, playerName, code, amount, { removeSuccess: successPattern, removeNone: nonePattern }) {
  // A name that had to be cleaned could become another player's name: never send it.
  if (template.includes('{name}') && safeArg(playerName).replace(/"/g, '') !== String(playerName ?? '')) {
    return { status: 'badname', removed: 0 };
  }
  const command = template
    .split('{gameId}')
    .join(safeArg(pog.gameId))
    .split('{name}')
    .join(safeArg(playerName))
    .split('{item}')
    .join(safeArg(code))
    .split('{amount}')
    .join(String(amount));
  let result;
  try {
    const res = await takaro.gameserver.gameServerControllerExecuteCommand(data.gameServerId, { command });
    result = res.data.data ?? {};
  } catch (err) {
    const status = httpStatus(err);
    console.error(`item-bingo: remove command error (${status ?? 'no answer'}): ${command}: ${errText(err)}`);
    // The game answered "no" (Takaro turns success:false into GameServerCommandRejectedError): nothing taken.
    const rejected = err?.name === 'GameServerCommandRejectedError';
    return { status: rejected || clearRefusal(status) ? 'failed' : 'unsure', removed: 0 };
  }
  const raw = String(result.rawResult ?? '');
  if (result.success === false) {
    console.log(`item-bingo: remove command failed: ${command} -> ${raw}`);
    return { status: 'failed', removed: 0 };
  }
  if (nonePattern && nonePattern.test(raw)) {
    console.log(`item-bingo: nothing to remove: ${command} -> ${raw}`);
    return { status: 'failed', removed: 0 };
  }
  if (!successPattern) return { status: 'ok', removed: amount };
  // Some connectors (Minecraft through Takaro) send no answer text for any command. Nothing can be
  // confirmed then; the snapshot showed the items, so the removal counts (else the square could never be marked).
  if (!raw.trim()) {
    console.log(`item-bingo: the game sent no answer to ${command}; counted as taken`);
    return { status: 'ok', removed: amount };
  }
  const match = successPattern.exec(raw);
  if (!match) {
    // The command ran but the answer is not the expected one: the items may be gone. No second try for a while.
    console.error(`item-bingo: remove command not confirmed, check by hand: ${command} -> ${raw}`);
    return { status: 'unsure', removed: 0 };
  }
  // "Removed 3 item(s)": the pattern's first group, else the number right after the match. Fewer than asked = the snapshot was stale.
  const count = match[1] !== undefined ? [match[1], match[1]] : /^\s*(\d+)/.exec(raw.slice(match.index + match[0].length));
  if (count && Number(count[1]) === 0) {
    console.log(`item-bingo: remove command took nothing: ${command} -> ${raw}`);
    return { status: 'failed', removed: 0 };
  }
  if (count && Number(count[1]) < amount) {
    console.error(`item-bingo: only ${count[1]} of ${amount} ${code} taken from ${playerName}: ${raw}`);
    return { status: 'partial', removed: Number(count[1]) };
  }
  return { status: 'ok', removed: amount };
}

/**
 * `bingo check`: marks every square whose items the player holds (and, in consume mode, hands in).
 * Returns { known, newly: [idx], marks, partial: [idx], failed: [idx], unsure: [idx] }.
 */
export async function checkCard(round, cfg, pog, playerName, cardRec) {
  const playerId = pog.playerId;
  const inventory = await readInventory(playerId);
  if (!inventory.known) return { known: false };
  const card = cardRec.card;
  const { marks, taken } = await currentMarks(round, playerId, card);
  const newly = [];
  const partial = [];
  const failed = [];
  const unsure = [];
  let badName = false;
  for (let i = 0; i < CARD_SIZE; i++) {
    if (marks[i]) continue;
    const still = Math.max(1, round.need - taken[i]);
    if (heldAmount(inventory, card.items[i]) < (round.consume ? still : round.need)) continue;
    if (!round.consume) {
      marks[i] = true;
      newly.push(i);
      continue;
    }
    const template = removeCommandFor(cfg, round.listName);
    if (!template) continue; // the caller refuses consume mode without a command
    // One removal at a time per square, even when the player sends check twice at once.
    const take = await gate(takeGateKey(round.id, i), playerId, new Date(Date.now() + UNSURE_MS).toISOString());
    if (!take) {
      // Another check holds this square: done (took row) or still busy.
      const other = await currentMarks(round, playerId, card);
      if (other.marks[i]) marks[i] = true;
      else unsure.push(i);
      continue;
    }
    // Never take items for a round that has ended meanwhile (stop, time up, last place won).
    const live = await loadRound();
    if (!live || live.id !== round.id || !live.active) {
      await deleteRow(take);
      break;
    }
    // Read again under the gate: a check that ran meanwhile may have taken (some of) the items.
    const now = await currentMarks(round, playerId, card);
    if (now.marks[i]) {
      marks[i] = true;
      continue;
    }
    const want = Math.max(1, round.need - now.taken[i]);
    const res = await removeItems(template, pog, playerName, card.items[i], want, cfg);
    if (res.status === 'ok') {
      marks[i] = true;
      newly.push(i);
      try {
        await takaro.variable.variableControllerCreate({
          key: tookKey(round.id, i),
          value: new Date().toISOString(),
          expiresAt: keepUntil(round),
          ...scope(playerId),
        });
      } catch (err) {
        console.error(`item-bingo: could not record taken items of square ${i} for ${playerId}: ${errText(err)}`);
      }
      // The gate stays (it expires): a check that read the card before this one cannot take the items again.
    } else if (res.status === 'partial') {
      // Count what was taken; the next check only asks for the rest.
      try {
        await takaro.variable.variableControllerIncrement({ key: partKey(round.id, i), amount: res.removed, expiresAt: keepUntil(round), ...scope(playerId) });
        await deleteRow(take);
      } catch (err) {
        // Not counted: keep the gate (it expires), so no second removal right away.
        console.error(`item-bingo: LOST ITEMS, check by hand: ${res.removed}x ${card.items[i]} taken from ${playerId} not counted: ${errText(err)}`);
      }
      partial.push(i);
    } else if (res.status === 'failed') {
      failed.push(i);
      await deleteRow(take);
    } else if (res.status === 'badname') {
      badName = true;
      await deleteRow(take);
      break;
    } else {
      // Maybe taken: the gate stays until it expires, so a late command can never take the items twice.
      unsure.push(i);
    }
  }
  if (marks.some((m, i) => m && !card.marks[i])) await saveMarks(round, playerId, marks);
  return { known: true, newly, marks, partial, failed, unsure, badName };
}

// ---- prizes ----------------------------------------------------------------------------------

async function playerName(playerId) {
  try {
    return (await takaro.player.playerControllerGetOne(playerId)).data.data.name;
  } catch {
    return 'a player';
  }
}

/**
 * Pays a prize. What clearly failed (a refusal from the API) is saved as a pending row and retried on the
 * player's next bingo command; what failed unclearly (timeout) is only logged, never paid twice.
 * Returns { got: [text], pending: bool, unsure: bool }.
 */
export async function payPrize(round, playerId, kind, prize, currencyName) {
  const got = [];
  const left = { currency: 0, items: [] };
  let unsure = false;
  if (prize.currency > 0) {
    try {
      await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(data.gameServerId, playerId, { currency: prize.currency });
      got.push(`${prize.currency.toLocaleString('en-US')} ${currencyName}`);
    } catch (err) {
      const status = httpStatus(err);
      if (clearRefusal(status)) left.currency = prize.currency;
      else unsure = true;
      console.error(`item-bingo: NOT PAID (${status ?? 'no answer'}) ${prize.currency} to ${playerId} for ${kind} of round ${round.id}: ${errText(err)}`);
    }
  }
  for (const item of prize.items) {
    try {
      await takaro.gameserver.gameServerControllerGiveItem(data.gameServerId, playerId, {
        name: item.item,
        amount: item.amount,
        quality: item.quality,
      });
      got.push(`${item.amount}x ${shortName(item.item)}`);
    } catch (err) {
      const status = httpStatus(err);
      if (clearRefusal(status)) left.items.push(item);
      else unsure = true;
      console.error(`item-bingo: NOT GIVEN (${status ?? 'no answer'}) ${item.amount}x ${item.item} to ${playerId} for ${kind} of round ${round.id}: ${errText(err)}`);
    }
  }
  let pending = false;
  if (left.currency > 0 || left.items.length) {
    try {
      await putRow(pendingKey(round.id, kind), playerId, JSON.stringify(left));
      pending = true;
    } catch (err) {
      console.error(`item-bingo: UNPAID, check by hand: ${JSON.stringify(left)} to ${playerId} (${kind}, round ${round.id}): ${errText(err)}`);
      unsure = true;
    }
  }
  return { got, pending, unsure };
}

/** Retries prizes that could not be paid before, from any round. Returns texts of what was paid now. */
export async function retryPending(playerId, currencyName) {
  const out = [];
  let rows;
  try {
    rows = await searchPrefix(PENDING_PREFIX, playerId);
  } catch (err) {
    console.log(`item-bingo: could not read pending prizes: ${errText(err)}`);
    return [];
  }
  // A few per command: a long backlog must not run past the sandbox time limit.
  for (const row of rows.filter((r) => r.playerId === playerId).slice(0, 5)) {
    const left = parseJson(row.value);
    if (!left) continue;
    // One retry at a time: take the row away before paying, so a parallel command cannot pay it too.
    const lock = await gate(retryKey(row.id), playerId, new Date(Date.now() + 10 * MIN_MS).toISOString());
    if (!lock) continue;
    if (!(await deleteRow(row))) continue;
    if (!row.key.startsWith(PENDING_PREFIX)) continue;
    const [, roundId, kind] = row.key.split(':');
    const prize = cleanPrize(left);
    const res = await payPrize({ id: roundId }, playerId, kind, prize, currencyName);
    out.push(...res.got);
    if (res.pending || res.unsure) out.stillOwed = true;
  }
  return out;
}

/**
 * After a check that completed a line: the player takes the next place, once per round.
 * Returns { place, prize } or null when they had a place already.
 */
export async function claimPlace(round, playerId, name) {
  const lineGate = await gate(lineGateKey(round.id), playerId, keepUntil(round));
  if (!lineGate) return null;
  let place;
  try {
    place = Number((await increment(placesKey(round.id), null, keepUntil(round))).value);
  } catch (err) {
    // A clear refusal gave no place: let the next check try again. After a timeout the place may be counted:
    // keep the gate (no second place) and leave it to staff.
    if (clearRefusal(httpStatus(err))) await deleteRow(lineGate);
    else console.error(`item-bingo: PLACE UNCLEAR, check by hand: line of ${name} in round ${round.id}: ${errText(err)}`);
    throw err;
  }
  const prizes = round.prizes ?? [];
  const prize = place <= prizes.length ? prizes[place - 1] : null;
  try {
    await takaro.variable.variableControllerCreate({
      key: winKey(round.id),
      value: JSON.stringify({ place, name, at: new Date().toISOString() }),
      expiresAt: keepUntil(round),
      ...scope(playerId),
    });
  } catch (err) {
    console.error(`item-bingo: could not record place ${place} of ${name}: ${errText(err)}`);
  }
  if (prize || !prizes.length) {
    try {
      await increment(TOTAL_KEY, playerId);
    } catch (err) {
      console.log(`item-bingo: could not count the win of ${name}: ${errText(err)}`);
    }
  }
  return { place, prize, placesTotal: prizes.length };
}

/** Full card: the bonus once per player per round. True when this call won it. */
export async function claimFull(round, playerId, name) {
  const fullGate = await gate(fullGateKey(round.id), playerId, keepUntil(round));
  if (!fullGate) return false;
  try {
    await takaro.variable.variableControllerCreate({
      key: fullWinKey(round.id),
      value: JSON.stringify({ name, at: new Date().toISOString() }),
      expiresAt: keepUntil(round),
      ...scope(playerId),
    });
  } catch (err) {
    console.error(`item-bingo: could not record the full card of ${name}: ${errText(err)}`);
  }
  return true;
}

// ---- winners ---------------------------------------------------------------------------------

/** Line winners (only places with a prize when the round has prizes) and full-card winners of a round. */
export async function winnersOf(roundId, placesTotal = 0) {
  const lines = (await searchRows([winKey(roundId)], null))
    .map((r) => parseJson(r.value))
    .filter((w) => w && Number.isFinite(w.place) && (!placesTotal || w.place <= placesTotal))
    .sort((a, b) => a.place - b.place);
  const full = (await searchRows([fullWinKey(roundId)], null))
    .map((r) => parseJson(r.value))
    .filter(Boolean)
    .sort((a, b) => (a.at < b.at ? -1 : 1));
  return { lines, full };
}

export async function leaderboard(limit = 5) {
  const rows = (await searchRows([TOTAL_KEY], null)).filter((r) => r.playerId && Number(r.value) > 0);
  rows.sort((a, b) => Number(b.value) - Number(a.value));
  const out = [];
  for (const row of rows.slice(0, limit)) out.push({ name: await playerName(row.playerId), wins: Number(row.value) });
  return out;
}
