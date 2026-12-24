import { takaro } from '@takaro/helpers';

export const STATS_KEY = 'kt_stats';
// The current streak of a player as an atomic counter (1.1.0). kt_stats.currentStreak mirrors it for display.
export const STREAK_KEY = 'kt_streak';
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
 *
 * Note: read-modify-write — concurrent events for the same player may lose an update
 * (no atomic ops in the variable API). Accepted limitation; rare in practice.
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

export async function setPlayerStats(gameServerId, moduleId, playerId, stats) {
  await writeVariable(gameServerId, moduleId, STATS_KEY, playerId, stats);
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

/**
 * Changes the stored stats of a player with `mutate(stats)` (synchronous, may run more than once) and
 * returns what was saved. The record is read again right before the write: when another handler wrote
 * in between, the change is applied again on the fresh record, so that handler's kills, deaths and
 * points are not overwritten. The variable API has no compare-and-set, so a write in the last
 * milliseconds can still be lost; nothing that pays out depends on this record alone.
 */
export async function updatePlayerStats(gameServerId, moduleId, playerId, mutate) {
  const attempts = 3;
  for (let attempt = 1; ; attempt++) {
    const before = await findVariable(gameServerId, moduleId, STATS_KEY, playerId);
    const stats = parseStats(before, playerId);
    mutate(stats);
    const current = await findVariable(gameServerId, moduleId, STATS_KEY, playerId);
    const changed = (before ? before.value : null) !== (current ? current.value : null);
    if (changed && attempt < attempts) continue;
    if (changed) console.error(`tracker-helpers: stats of player ${playerId} keep changing, saving anyway`);
    const value = JSON.stringify(stats);
    if (current) {
      await takaro.variable.variableControllerUpdate(current.id, { value });
    } else {
      await takaro.variable.variableControllerCreate({ key: STATS_KEY, value, gameServerId, moduleId, playerId });
    }
    return stats;
  }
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

export async function deleteAllPlayerStats(gameServerId, moduleId) {
  const limit = 100;
  let iterations = 0;

  while (true) {
    if (iterations > 100) {
      console.error('deleteAllPlayerStats: safety limit reached, some records may remain');
      break;
    }

    const res = await takaro.variable.variableControllerSearch({
      filters: {
        key: [STATS_KEY, STREAK_KEY],
        gameServerId: [gameServerId],
        moduleId: [moduleId],
      },
      limit,
      page: 0,
    });

    const records = res.data.data;
    if (records.length === 0) break;

    // Delete all records in parallel; use allSettled so one failure doesn't abort the rest
    const results = await Promise.allSettled(records.map((record) => takaro.variable.variableControllerDelete(record.id)));
    for (const result of results) {
      if (result.status === 'rejected') {
        console.error(`tracker-helpers: deleteAllPlayerStats failed to delete a variable: ${result.reason}`);
      }
    }

    if (records.length < limit) break;
    iterations++;
  }
}

// Returns true if a stats record was found and deleted, false if none existed. The streak counter goes too.
export async function deletePlayerStats(gameServerId, moduleId, playerId) {
  const streak = await findVariable(gameServerId, moduleId, STREAK_KEY, playerId);
  if (streak) await takaro.variable.variableControllerDelete(streak.id);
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

// One death per player inside this window: the same death handled twice at the same moment counts once.
// One row per player that expires by itself, not one row per event.
const DEATH_GATE_TTL_MS = 3 * 1000;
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
// log also echoes text that players or commands produce (chat, "Executing command 'say ...'", ...). Such a
// line can come in as a kill or death event (gettakaro/takaro#8099). The event carries the line as `msg`.
// A real line STARTS with one of these markers (after the optional log timestamp).
const LOG_PREFIX = /^\d{4}-\d\d-\d\dT\S+ \S+ INF /;
const REAL_KILL_LINE = /^(?:\[(?:CSMM_Patrons|PrismaCore)\]entityKilled: |Entity .+ \d+ killed by .+ \d+$)/;
const REAL_DEATH_LINE = /^(?:\[(?:CSMM_Patrons|PrismaCore)\]playerDied: |GMSG: Player ')/;
// Text that only a 7 Days to Die log line has. Found anywhere else than at the start, the line quotes it.
const SDTD_MARKER = /entityKilled: |playerDied: |GMSG: |Chat \(from '|Chat handled by mod '|Executing command '|Entity .+ \d+ killed by /;

/**
 * False when the event was read from a log line that only quotes a kill or death (chat, a command echo).
 * kind: 'kill' or 'death'. Events without a line (`msg`), and lines of other games, are trusted.
 */
export function isRealEvent(eventData, kind) {
  const raw = eventData && typeof eventData.msg === 'string' ? eventData.msg.trim() : '';
  if (raw === '') return true;
  const msg = raw.replace(LOG_PREFIX, '');
  if ((kind === 'kill' ? REAL_KILL_LINE : REAL_DEATH_LINE).test(msg)) return true;
  return !SDTD_MARKER.test(msg);
}

async function incrementVariable(gameServerId, moduleId, playerId, key, amount, ttlMs) {
  const body = { key, amount, gameServerId, moduleId };
  if (playerId) body.playerId = playerId;
  if (ttlMs) body.expiresAt = new Date(Date.now() + Math.max(ttlMs, 1000)).toISOString();
  const res = await takaro.variable.variableControllerIncrement(body);
  return Number(res.data.data.value);
}

/** Atomic once-gate: of all callers inside the time window only the first gets true. */
export async function firstTime(gameServerId, moduleId, playerId, key, ttlMs) {
  return (await incrementVariable(gameServerId, moduleId, playerId, key, 1, ttlMs)) === 1;
}

/**
 * True when this death has not been handled yet. A death with the timestamp of the last counted death is a
 * repeat; two deaths of one player inside a few seconds are one death handled twice. When the gate cannot
 * be reached the death is counted: plain stat tracking never depends on it.
 */
export async function claimDeath(gameServerId, moduleId, playerId, eventData, stats) {
  const ts = eventData && eventData.timestamp ? String(eventData.timestamp) : '';
  if (ts && stats.lastDeathTs === ts) return false;
  try {
    return await firstTime(gameServerId, moduleId, playerId, 'kt_dg', DEATH_GATE_TTL_MS);
  } catch (err) {
    console.error(`kill-tracker: death gate not available, counting the death without it: ${err}`);
    return true;
  }
}

function wholeNumber(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Ends the streak of a player who died and returns { ended, remaining }: `ended` kills were taken off the
 * atomic streak counter by this call. Of two calls for the same streak only one gets it (the other sees a
 * negative counter and gives its part back), so a streak is shut down once. Kills booked while the death
 * is handled stay on the counter as `remaining`. Throws when the counter cannot be reached.
 */
export async function takeStreak(gameServerId, moduleId, playerId, stats) {
  if (stats.streakV !== 2) {
    // A record written by 1.0.0: the streak is only in the stats record, there is no counter yet.
    return { ended: wholeNumber(stats.currentStreak), remaining: 0 };
  }
  const row = await findVariable(gameServerId, moduleId, STREAK_KEY, playerId);
  const value = row ? wholeNumber(row.value) : 0;
  if (value === 0) return { ended: 0, remaining: 0 };
  const left = await incrementVariable(gameServerId, moduleId, playerId, STREAK_KEY, -value);
  if (left < 0) {
    await incrementVariable(gameServerId, moduleId, playerId, STREAK_KEY, value);
    return { ended: 0, remaining: 0 };
  }
  return { ended: value, remaining: left };
}

/**
 * Books one kill for a player: stats, points, streak and streak bonuses, saved before it returns.
 * killType 'pvp' or 'mob'; with streakKillTypes 'pvp' a mob kill leaves the streak alone.
 * The streak comes from an atomic counter, so two kills handled at the same moment get two different
 * streak values and a milestone (every-N bonus, named streak) is reached by exactly one of them.
 * When the counter cannot be reached the kill is still counted, without streak bonus.
 * `extraPoints` (a shutdown bonus) is added in the same save.
 * Returns { stats, pointsEarned, bonusAwarded, namedStreak, namedBonus }.
 */
export async function bookKill(gameServerId, moduleId, playerId, killType, config, basePoints, multiplier, extraPoints = 0) {
  const countsForStreak = killType === 'pvp' || config.streakKillTypes !== 'pvp';
  let counter = null;
  if (countsForStreak) {
    try {
      counter = await incrementVariable(gameServerId, moduleId, playerId, STREAK_KEY, 1);
    } catch (err) {
      console.error(`kill-tracker: streak counter not available, counting the kill without streak bonus: ${err}`);
    }
  }

  const pointsEarned = basePoints * multiplier;
  let result;
  const stats = await updatePlayerStats(gameServerId, moduleId, playerId, (s) => {
    result = { pointsEarned, bonusAwarded: 0, namedStreak: null, namedBonus: 0, legacyStreak: 0 };
    s.kills += 1;
    if (killType === 'pvp') {
      s.pvpKills += 1;
    } else {
      s.mobKills += 1;
    }
    if (countsForStreak) {
      let streak;
      if (counter === null) {
        streak = wholeNumber(s.currentStreak) + 1;
      } else {
        streak = Math.max(1, counter);
        if (counter === 1 && s.streakV !== 2) {
          // First kill since the update from 1.0.0: carry the streak of the old record over.
          result.legacyStreak = wholeNumber(s.currentStreak);
          streak += result.legacyStreak;
        }
        s.streakV = 2;
        if (config.streakBonusInterval > 0 && streak % config.streakBonusInterval === 0) {
          result.bonusAwarded = config.streakBonusPoints;
        }
        result.namedStreak = (config.namedStreaks || []).find((n) => n.kills === streak) || null;
        result.namedBonus = result.namedStreak ? result.namedStreak.bonusPoints : 0;
      }
      s.currentStreak = streak;
      if (streak > s.bestStreak) s.bestStreak = streak;
    }
    s.points += pointsEarned + result.bonusAwarded + result.namedBonus + extraPoints;
  });

  if (result.legacyStreak > 0) {
    try {
      await incrementVariable(gameServerId, moduleId, playerId, STREAK_KEY, result.legacyStreak);
    } catch (err) {
      console.error(`kill-tracker: could not carry over the old streak of player ${playerId}: ${err}`);
    }
  }
  return { stats, ...result };
}

/** Points for ending a streak of `endedStreak` kills: flat + per streak kill, capped, never negative. */
export function shutdownBonus(config, endedStreak) {
  if (!config.shutdownEnabled || !config.streakResetOnDeath) return 0;
  if (!(endedStreak >= config.shutdownMinStreak)) return 0;
  const raw = config.shutdownBonusPoints + config.shutdownBonusPerKill * endedStreak;
  return Math.max(0, Math.min(raw, config.shutdownBonusMax));
}

/**
 * The killer's cooldown on this victim, claimed atomically. Call it only after takeStreak gave this death
 * the streak, so a kill that ends no streak never uses up the cooldown.
 * False when this killer already ended a streak of this victim inside the cooldown.
 */
export async function claimShutdownCooldown(gameServerId, moduleId, killerPlayerId, victimPlayerId, config) {
  const cooldownMs = config.shutdownCooldownMinutes * 60 * 1000;
  if (!(cooldownMs > 0)) return true;
  const free = await firstTime(gameServerId, moduleId, killerPlayerId, `kt_sd:${victimPlayerId}`, cooldownMs);
  if (!free) console.log(`kill-tracker: shutdown of ${victimPlayerId} by ${killerPlayerId} is inside the cooldown, no bonus`);
  return free;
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
