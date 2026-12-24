import { takaro } from '@takaro/helpers';

export const STATS_KEY = 'kt_stats';
export const SEASON_KEY = 'kt_season';

export const DEFAULT_STATS = {
  kills: 0,
  pvpKills: 0,
  mobKills: 0,
  deaths: 0,
  points: 0,
  currentStreak: 0,
  bestStreak: 0,
};

async function findVariable(gameServerId, moduleId, key, playerId) {
  const filters = {
    key: [key],
    gameServerId: [gameServerId],
    moduleId: [moduleId],
  };
  if (playerId) {
    filters.playerId = [playerId];
  }

  const res = await takaro.variable.variableControllerSearch({ filters });
  return res.data.data.length > 0 ? res.data.data[0] : null;
}

async function writeVariable(gameServerId, moduleId, key, playerId, value) {
  const existing = await findVariable(gameServerId, moduleId, key, playerId);
  const serialized = JSON.stringify(value);
  if (existing) {
    await takaro.variable.variableControllerUpdate(existing.id, { value: serialized });
  } else {
    const createData = {
      key,
      value: serialized,
      gameServerId,
      moduleId,
    };
    if (playerId) {
      createData.playerId = playerId;
    }
    await takaro.variable.variableControllerCreate(createData);
  }
}

/**
 * Get stats for a specific player. Returns DEFAULT_STATS if not found.
 * Merges parsed value with DEFAULT_STATS so partial/old records never cause NaN.
 * Read only: every change goes through updatePlayerStats (versioned write).
 */
export async function getPlayerStats(gameServerId, moduleId, playerId) {
  const variable = await findVariable(gameServerId, moduleId, STATS_KEY, playerId);
  if (!variable) return { ...DEFAULT_STATS };
  try {
    return { ...DEFAULT_STATS, ...JSON.parse(variable.value) };
  } catch (err) {
    console.error(`tracker-helpers: getPlayerStats failed to parse stats for player ${playerId}. Returning defaults. Error: ${err}`);
    return { ...DEFAULT_STATS };
  }
}

function parseStats(variable, playerId) {
  if (!variable) return { ...DEFAULT_STATS };
  try {
    return { ...DEFAULT_STATS, ...JSON.parse(variable.value) };
  } catch (err) {
    console.error(`tracker-helpers: failed to parse stats for player ${playerId}. Using defaults. Error: ${err}`);
    return { ...DEFAULT_STATS };
  }
}

function httpStatus(err) {
  const status = err && (err.status ?? (err.response && err.response.status));
  if (status) return Number(status);
  const match = /status code (\d{3})/.exec(String(err && err.message));
  return match ? Number(match[1]) : null;
}

// Handlers of one player that run at the same moment take turns; each turn is one read and one write.
const STATS_WRITE_ATTEMPTS = 12;

/**
 * Changes the stored stats of a player with `mutate(stats, exists)` and returns what was saved.
 * The write carries the row version that was read: when another handler saved in between, Takaro
 * refuses it (409) and the change is made again on the fresh record. So no kill, death or point is
 * lost or counted on an old streak, and what `mutate` saw last is exactly what is stored.
 * `mutate` is synchronous and may run several times; when it returns false nothing is written and
 * null is returned. Throws when the record could not be saved: the caller must then pay out nothing.
 */
export async function updatePlayerStats(gameServerId, moduleId, playerId, mutate) {
  for (let attempt = 1; attempt <= STATS_WRITE_ATTEMPTS; attempt++) {
    let row;
    let stats;
    let value;
    try {
      row = await findVariable(gameServerId, moduleId, STATS_KEY, playerId);
      stats = parseStats(row, playerId);
      if (mutate(stats, Boolean(row)) === false) return null;
      value = JSON.stringify(stats);
    } catch (err) {
      // Nothing was sent to be stored yet.
      throw notSaved(err);
    }
    try {
      if (row) {
        await takaro.variable.variableControllerUpdate(row.id, { value, version: row.version });
      } else {
        await takaro.variable.variableControllerCreate({ key: STATS_KEY, value, gameServerId, moduleId, playerId });
      }
      return stats;
    } catch (err) {
      const status = httpStatus(err);
      // 409: another handler wrote (or created) the record first. 404: it was reset meanwhile. Read again.
      if (status !== 409 && status !== 404) throw err;
    }
  }
  throw notSaved(new Error(`stats of player ${playerId} changed ${STATS_WRITE_ATTEMPTS} times in a row, not saved`));
}

function notSaved(err) {
  const error = err instanceof Error ? err : new Error(String(err));
  error.notSaved = true;
  return error;
}

// Answers Takaro gives before it writes anything: bad request, not allowed, invalid, rate limited.
const REFUSED_BEFORE_WRITE = [400, 401, 403, 422, 429];

/**
 * True when a failed updatePlayerStats certainly stored nothing: the read failed, its retries ran out,
 * or Takaro refused the write before doing it. After any other answer (5xx, 408, 499) or no answer at
 * all, the write may have been stored.
 */
export function wasNotSaved(err) {
  if (err && err.notSaved) return true;
  return REFUSED_BEFORE_WRITE.includes(httpStatus(err));
}

export async function getAllPlayerStats(gameServerId, moduleId) {
  const results = [];
  const limit = 100;
  let page = 0;

  while (true) {
    const res = await takaro.variable.variableControllerSearch({
      filters: {
        key: [STATS_KEY],
        gameServerId: [gameServerId],
        moduleId: [moduleId],
      },
      limit,
      page,
    });

    const records = res.data.data;
    for (const record of records) {
      if (!record.playerId) continue;
      try {
        const stats = { ...DEFAULT_STATS, ...JSON.parse(record.value) };
        results.push({ playerId: record.playerId, stats });
      } catch (err) {
        console.error(`tracker-helpers: getAllPlayerStats failed to parse stats for player ${record.playerId}. Skipping. Error: ${err}`);
      }
    }

    if (records.length < limit) break;
    page++;
  }

  return results;
}

/** Deletes every stats record of this installation. Returns how many records could NOT be deleted. */
export async function deleteAllPlayerStats(gameServerId, moduleId) {
  const limit = 100;
  const failed = new Set();

  for (let pass = 0; pass < 1000; pass++) {
    // Records that could not be deleted stay at the front of the list: page past them.
    const res = await takaro.variable.variableControllerSearch({
      filters: {
        key: [STATS_KEY],
        gameServerId: [gameServerId],
        moduleId: [moduleId],
      },
      limit,
      page: Math.floor(failed.size / limit),
    });

    const records = res.data.data.filter((record) => !failed.has(record.id));
    if (records.length === 0) {
      if (res.data.data.length < limit) break;
      continue;
    }

    // In small groups: the sandbox allows 16 requests at a time. allSettled: one failure does not stop the rest.
    for (let i = 0; i < records.length; i += 10) {
      const group = records.slice(i, i + 10);
      const results = await Promise.allSettled(group.map((record) => takaro.variable.variableControllerDelete(record.id)));
      results.forEach((result, index) => {
        if (result.status === 'rejected' && httpStatus(result.reason) !== 404) {
          failed.add(group[index].id);
          console.error(`tracker-helpers: deleteAllPlayerStats failed to delete a variable: ${result.reason}`);
        }
      });
    }
  }
  return failed.size;
}

// Returns true if a stats record was found and deleted, false if none existed.
export async function deletePlayerStats(gameServerId, moduleId, playerId) {
  const variable = await findVariable(gameServerId, moduleId, STATS_KEY, playerId);
  if (variable) {
    await takaro.variable.variableControllerDelete(variable.id);
    return true;
  }
  return false;
}

export async function getSeasonInfo(gameServerId, moduleId) {
  const defaultSeason = { number: 1, startedAt: new Date().toISOString() };
  const variable = await findVariable(gameServerId, moduleId, SEASON_KEY, null);
  if (!variable) {
    return { ...defaultSeason };
  }
  try {
    const season = JSON.parse(variable.value);
    if (typeof season.number !== 'number' || isNaN(season.number)) {
      console.error(`tracker-helpers: getSeasonInfo found invalid season number (${season.number}). Returning defaults.`);
      return { ...defaultSeason };
    }
    return season;
  } catch (err) {
    console.error(`tracker-helpers: getSeasonInfo failed to parse season data. Returning defaults. Error: ${err}`);
    return { ...defaultSeason };
  }
}

export async function setSeasonInfo(gameServerId, moduleId, data) {
  await writeVariable(gameServerId, moduleId, SEASON_KEY, null, data);
}

export function formatKD(kills, deaths) {
  if (kills === 0 && deaths === 0) return 'N/A';
  if (deaths === 0) return `${kills} (no deaths)`;
  return (kills / deaths).toFixed(2);
}

export function sortByRank(allStats) {
  return [...allStats].sort((a, b) => {
    if (b.stats.points !== a.stats.points) return b.stats.points - a.stats.points;
    return b.stats.kills - a.stats.kills;
  });
}

// ---------- 1.1.0: config, guards, gates, streak names, shutdown bonus, Discord feed ----------

export const DEFAULT_NAMED_STREAKS = [
  { kills: 3, name: 'Killing Spree', bonusPoints: 0 },
  { kills: 5, name: 'Rampage', bonusPoints: 0 },
  { kills: 10, name: 'Unstoppable', bonusPoints: 0 },
  { kills: 15, name: 'Godlike', bonusPoints: 0 },
];

// A death whose event time is this close to the last counted death of the player is the same death again.
const DEATH_REPEAT_MS = 2000;
const MAX_POINTS = 1e9;
const DISCORD_MAX = 1900;

/** One chat line: no line breaks (7 Days to Die shows them raw), no control characters. */
export function oneLine(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function num(value, fallback, min, max) {
  const n = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function int(value, fallback, min, max) {
  return Math.floor(num(value, fallback, min, max));
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/** The named streak list from the config: bad entries are dropped, a broken list falls back to the default. */
export function parseNamedStreaks(raw) {
  let list = raw;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch (err) {
      console.error(`kill-tracker: namedStreaks is not valid JSON (${err.message}), using the default list`);
      return DEFAULT_NAMED_STREAKS.map((s) => ({ ...s }));
    }
  }
  if (list === undefined || list === null) return DEFAULT_NAMED_STREAKS.map((s) => ({ ...s }));
  if (!Array.isArray(list)) {
    console.error('kill-tracker: namedStreaks is not a list, using the default list');
    return DEFAULT_NAMED_STREAKS.map((s) => ({ ...s }));
  }
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    const kills = entry && typeof entry === 'object' ? Number(entry.kills) : NaN;
    const name = entry && typeof entry === 'object' ? oneLine(entry.name).slice(0, 40) : '';
    if (!Number.isInteger(kills) || kills < 1 || kills > 100000 || !name) {
      console.error(`kill-tracker: skipping a named streak that needs whole "kills" >= 1 and a "name": ${JSON.stringify(entry)}`);
      continue;
    }
    if (seen.has(kills)) {
      console.error(`kill-tracker: skipping a second named streak for ${kills} kills (${name})`);
      continue;
    }
    seen.add(kills);
    out.push({ kills, name, bonusPoints: int(entry.bonusPoints, 0, 0, MAX_POINTS) });
  }
  if (list.length > 0 && out.length === 0) {
    console.error('kill-tracker: no usable entry in namedStreaks, using the default list');
    return DEFAULT_NAMED_STREAKS.map((s) => ({ ...s }));
  }
  return out.sort((a, b) => a.kills - b.kills);
}

/**
 * The config with code-side defaults and limits, so an old (1.0.0) or hand-edited config still works.
 * The 1.0.0 fields keep their 1.0.0 meaning and defaults.
 */
export function readConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  return {
    pvpKillPoints: num(c.pvpKillPoints, 10, 0, MAX_POINTS),
    mobKillPoints: num(c.mobKillPoints, 1, 0, MAX_POINTS),
    deathPenalty: num(c.deathPenalty, 5, 0, MAX_POINTS),
    streakBonusInterval: num(c.streakBonusInterval, 5, 0, MAX_POINTS),
    streakBonusPoints: num(c.streakBonusPoints, 25, 0, MAX_POINTS),
    streakBroadcast: bool(c.streakBroadcast, true),
    streakResetOnDeath: bool(c.streakResetOnDeath, true),
    awardCurrency: bool(c.awardCurrency, false),
    leaderboardPageSize: int(c.leaderboardPageSize, 10, 1, 25),
    killBroadcast: bool(c.killBroadcast, false),
    streakKillTypes: c.streakKillTypes === 'pvp' ? 'pvp' : 'all',
    namedStreaksEnabled: bool(c.namedStreaksEnabled, false),
    namedStreaks: bool(c.namedStreaksEnabled, false) ? parseNamedStreaks(c.namedStreaks) : [],
    shutdownEnabled: bool(c.shutdownEnabled, false),
    shutdownMinStreak: int(c.shutdownMinStreak, 5, 1, 100000),
    shutdownBonusPoints: int(c.shutdownBonusPoints, 25, 0, MAX_POINTS),
    shutdownBonusPerKill: int(c.shutdownBonusPerKill, 0, 0, MAX_POINTS),
    shutdownBonusMax: int(c.shutdownBonusMax, 250, 0, MAX_POINTS),
    shutdownBroadcast: bool(c.shutdownBroadcast, true),
    shutdownCooldownMinutes: num(c.shutdownCooldownMinutes, 30, 0, 525600),
    discordChannelId: typeof c.discordChannelId === 'string' ? c.discordChannelId.trim() : '',
    discordPostPvpKills: bool(c.discordPostPvpKills, true),
    discordPostStreaks: bool(c.discordPostStreaks, true),
    discordPostShutdowns: bool(c.discordPostShutdowns, true),
  };
}

// 7 Days to Die: Takaro reads kills and deaths from log lines with patterns that are not anchored, and the
// log also echoes text that players or commands produce (chat, "Executing command 'say ...'", "Denying
// command '...'"). Such a line comes in as a kill or death event (gettakaro/takaro#8099), with the line as
// `msg`. These are Takaro's own 7 Days to Die patterns: a real line matches from its first character.
const LOG_PREFIX = /^\d{4}-\d\d-\d\dT\S+ \S+ INF /;
const SDTD_KILL = /\[(?:CSMM_Patrons|PrismaCore)\]entityKilled: .+ \(.+\) killed \w+ .+ with .+|Entity [\w\s\u00C0-\u024F]+ \d+ killed by .+ \d+/;
const SDTD_DEATH = /GMSG: Player '.+' died|\[(?:CSMM_Patrons|PrismaCore)\]playerDied: .+ \(.+\) died @ [-\d]+ [-\d]+ [-\d]+/;

/**
 * False when the event was read from a log line that only quotes a kill or death: the 7 Days to Die
 * pattern of this event is in the line, but not at its start. kind: 'kill' or 'death'.
 * Events without a line and lines without that pattern (other games write their own text) are trusted.
 */
export function isRealEvent(eventData, kind) {
  const raw = eventData && typeof eventData.msg === 'string' ? eventData.msg.trim() : '';
  if (raw === '') return true;
  const match = (kind === 'kill' ? SDTD_KILL : SDTD_DEATH).exec(raw.replace(LOG_PREFIX, ''));
  return !match || match.index === 0;
}

async function incrementVariable(gameServerId, moduleId, playerId, key, amount, ttlMs) {
  const body = { key, amount, gameServerId, moduleId };
  if (playerId) body.playerId = playerId;
  if (ttlMs) body.expiresAt = new Date(Date.now() + Math.max(ttlMs, 1000)).toISOString();
  const res = await takaro.variable.variableControllerIncrement(body);
  return res.data.data;
}

function wholeNumber(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Books the death of a player: deaths, death penalty, streak reset. Returns { stats, endedStreak }, or
 * null when this death was already counted. All of it is one versioned save of the stats record:
 * - a streak is ended by exactly one death, also when a kill of the victim or a second death is handled
 *   at the same moment (`endedStreak` is what the stored record held when this save went through);
 * - a repeat is told by EVENT time: a death within two seconds of the last counted death of this player
 *   is the same death delivered again. Deaths further apart always count, however late they are handled.
 */
export async function bookDeath(gameServerId, moduleId, playerId, config, eventData) {
  const eventTime = eventData && eventData.timestamp ? Date.parse(eventData.timestamp) : NaN;
  // Marks the record this handler writes, so an unclear answer to the save can be checked afterwards.
  const deathId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let endedStreak = 0;
  let stats;
  try {
    stats = await updatePlayerStats(gameServerId, moduleId, playerId, (s) => {
      const lastDeath = s.lastDeathTs ? Date.parse(s.lastDeathTs) : NaN;
      if (Number.isFinite(eventTime) && Number.isFinite(lastDeath) && Math.abs(eventTime - lastDeath) < DEATH_REPEAT_MS) return false;
      s.deaths += 1;
      s.points = Math.max(0, s.points - config.deathPenalty);
      endedStreak = 0;
      if (config.streakResetOnDeath) {
        endedStreak = wholeNumber(s.currentStreak);
        s.currentStreak = 0;
      }
      if (Number.isFinite(eventTime)) s.lastDeathTs = new Date(eventTime).toISOString();
      s.lastDeathId = deathId;
      return true;
    });
  } catch (err) {
    if (wasNotSaved(err)) throw err;
    // No clear answer (server error, timeout): the record tells whether this save went through.
    let stored = null;
    try {
      stored = await getPlayerStats(gameServerId, moduleId, playerId);
    } catch (readErr) {
      console.error(`kill-tracker: could not check whether the death of ${playerId} was saved: ${readErr}`);
    }
    if (!stored || stored.lastDeathId !== deathId) throw notSaved(err);
    console.log(`kill-tracker: the save of the death of ${playerId} answered with an error but was stored: ${err}`);
    stats = stored;
  }
  return stats ? { stats, endedStreak } : null;
}

/**
 * Books one kill for a player: stats, points, streak and streak bonuses, in one versioned save.
 * killType 'pvp' or 'mob'; with streakKillTypes 'pvp' a mob kill leaves the streak alone.
 * Kills handled at the same moment are saved one after the other, so each gets its own streak value and
 * a milestone (every-N bonus, named streak) is reached by exactly one of them.
 * `extraPoints` (a shutdown bonus) is added in the same save.
 * Returns { stats, pointsEarned, bonusAwarded, namedStreak, namedBonus }. Throws when the kill could not
 * be saved: nothing was booked, so nothing may be paid.
 */
export async function bookKill(gameServerId, moduleId, playerId, killType, config, basePoints, multiplier, extraPoints = 0) {
  const countsForStreak = killType === 'pvp' || config.streakKillTypes !== 'pvp';
  const pointsEarned = basePoints * multiplier;
  let result;
  const stats = await updatePlayerStats(gameServerId, moduleId, playerId, (s) => {
    result = { pointsEarned, bonusAwarded: 0, namedStreak: null, namedBonus: 0 };
    s.kills += 1;
    if (killType === 'pvp') {
      s.pvpKills += 1;
    } else {
      s.mobKills += 1;
    }
    if (countsForStreak) {
      s.currentStreak = wholeNumber(s.currentStreak) + 1;
      if (s.currentStreak > s.bestStreak) s.bestStreak = s.currentStreak;
      if (config.streakBonusInterval > 0 && s.currentStreak % config.streakBonusInterval === 0) {
        result.bonusAwarded = config.streakBonusPoints;
      }
      result.namedStreak = (config.namedStreaks || []).find((n) => n.kills === s.currentStreak) || null;
      result.namedBonus = result.namedStreak ? result.namedStreak.bonusPoints : 0;
    }
    s.points += pointsEarned + result.bonusAwarded + result.namedBonus + extraPoints;
    return true;
  });
  return { stats, ...result };
}

/** Points for ending a streak of `endedStreak` kills: flat + per streak kill, capped, never negative. */
export function shutdownBonus(config, endedStreak) {
  if (!config.shutdownEnabled || !config.streakResetOnDeath) return 0;
  if (!(endedStreak >= config.shutdownMinStreak)) return 0;
  const raw = config.shutdownBonusPoints + config.shutdownBonusPerKill * endedStreak;
  return Math.max(0, Math.min(raw, config.shutdownBonusMax));
}

const cooldownKey = (victimPlayerId) => `kt_sd:${victimPlayerId}`;

/**
 * The killer's cooldown on this victim, claimed atomically. Call it only for a death that really ended a
 * streak (bookDeath), so a kill that ends no streak never uses up the cooldown.
 * Returns { state, rowId }: state 'free' (claimed; rowId is the claimed row), 'none' (no cooldown
 * configured) or 'blocked' (this killer already ended a streak of this victim inside the cooldown).
 */
export async function claimShutdownCooldown(gameServerId, moduleId, killerPlayerId, victimPlayerId, config) {
  const cooldownMs = config.shutdownCooldownMinutes * 60 * 1000;
  if (!(cooldownMs > 0)) return { state: 'none', rowId: null };
  const key = cooldownKey(victimPlayerId);
  let row = await incrementVariable(gameServerId, moduleId, killerPlayerId, key, 1, cooldownMs);
  // A cooldown row always starts at 1 and always ends by itself. A row below 1, or any row without an
  // end (also one that now reads 1), is broken: it would block this pair forever or never block it.
  // Remove it and claim again with an end.
  const stored = await findVariable(gameServerId, moduleId, key, killerPlayerId);
  if (Number(row.value) < 1 || (stored && !stored.expiresAt)) {
    console.log(`kill-tracker: broken shutdown cooldown row of ${killerPlayerId} on ${victimPlayerId} (value ${row.value}), replaced`);
    await takaro.variable.variableControllerDelete(row.id);
    row = await incrementVariable(gameServerId, moduleId, killerPlayerId, key, 1, cooldownMs);
  }
  if (Number(row.value) === 1) return { state: 'free', rowId: row.id };
  console.log(`kill-tracker: shutdown of ${victimPlayerId} by ${killerPlayerId} is inside the cooldown, no bonus`);
  return { state: 'blocked', rowId: null };
}

/** Gives a claimed cooldown back when the shutdown it was claimed for was not booked: deletes the claimed row, and only that row. */
export async function releaseShutdownCooldown(rowId) {
  try {
    await takaro.variable.variableControllerDelete(rowId);
  } catch (err) {
    // 404: the row is already gone.
    if (httpStatus(err) !== 404) console.error(`kill-tracker: could not give back shutdown cooldown row ${rowId}: ${err}`);
  }
}

async function getSetting(gameServerId, key, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, gameServerId);
    return (res.data.data && res.data.data.value) || fallback;
  } catch (err) {
    console.error(`kill-tracker: could not read setting ${key}: ${err}`);
    return fallback;
  }
}

export const getPrefix = (gameServerId) => getSetting(gameServerId, 'commandPrefix', '/');
export const getCurrencyName = (gameServerId) => getSetting(gameServerId, 'currencyName', 'coins');

/**
 * Everything typed after the command word, without surrounding quotes: "John Doe" from `/resetstats John Doe`.
 * Falls back to the parsed argument when the raw chat line is not available.
 */
export function restOfLine(chatMessage, prefix, parsedArg) {
  const raw = String((chatMessage && chatMessage.msg) ?? '').trim();
  let rest = String(parsedArg ?? '').trim();
  if (prefix && raw.startsWith(prefix)) {
    const afterPrefix = raw.slice(prefix.length).trim();
    const space = afterPrefix.search(/\s/);
    if (space > 0) rest = afterPrefix.slice(space).trim();
  }
  return rest.replace(/^"(.*)"$/, '$1').trim();
}

/** Sends lines to one player, one message per line (some games show a line break as raw text). */
export async function pmLines(pog, lines) {
  for (const line of lines) {
    await pog.pm(line);
  }
}

export async function broadcast(gameServerId, message, what) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(gameServerId, { message: oneLine(message), opts: {} });
  } catch (err) {
    console.error(`kill-tracker: failed to broadcast ${what}: ${err}`);
  }
}

/** A player name that is safe inside a Discord message: no markdown, no mentions, no links. */
export function discordName(name) {
  return (
    oneLine(name)
      .replace(/([\\*_~`|>\[\]()#])/g, '\\$1')
      .replace(/@/g, '@\u200b')
      .replace(/:\/\//g, ':\u200b//')
      .slice(0, 80) || 'Unknown'
  );
}

/** Posts the lines as one Discord message. Never throws: the kill feed must not break stat tracking. */
export async function postDiscord(config, lines) {
  if (!config.discordChannelId || lines.length === 0) return false;
  try {
    await takaro.discord.discordControllerSendMessage(config.discordChannelId, {
      message: lines.join('\n').slice(0, DISCORD_MAX),
    });
    return true;
  } catch (err) {
    console.error(`kill-tracker: Discord kill feed failed (check the channel id and the bot's access): ${err}`);
    return false;
  }
}

/** "(+25 points)" or, with awardCurrency on, "(+25 points and 25 Coins)". Empty when nothing was earned. */
export function rewardText(points, config, currencyName) {
  if (!(points > 0)) return '';
  return config.awardCurrency ? ` (+${points} points and ${points} ${currencyName})` : ` (+${points} points)`;
}
