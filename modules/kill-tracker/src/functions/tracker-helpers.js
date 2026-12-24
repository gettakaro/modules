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
        key: [STATS_KEY],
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

// Returns true if a record was found and deleted, false if none existed.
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

// Takaro can hand a hook the same event more than once; a duplicate inside this window is ignored.
const EVENT_GATE_TTL_MS = 10 * 60 * 1000;
// Two racing kills can both reach the same streak value; only one of them gets the milestone.
const MILESTONE_GATE_TTL_MS = 60 * 1000;
// A streak can only be ended once; covers a death that is handled twice at the same time.
const SHUTDOWN_VICTIM_GATE_TTL_MS = 10 * 1000;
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

// 7 Days to Die also reports every chat line as a log line, and its event patterns are not anchored:
// text typed in chat can come in as a kill or death event (gettakaro/takaro#8099).
// Anchored to the start, so a player name that contains this text cannot hide a real event.
const CHAT_LINE = /^(?:\S+ \S+ INF )?(?:Chat handled by mod '[^']*': )?Chat \(from '/;

/** True when the event was read from a chat line: it is not a real kill or death. */
export function isChatEvent(eventData) {
  const msg = eventData && typeof eventData.msg === 'string' ? eventData.msg.trim() : '';
  return msg !== '' && CHAT_LINE.test(msg);
}

/** Atomic once-gate: of all callers inside the time window only the first gets true. */
export async function firstTime(gameServerId, moduleId, playerId, key, ttlMs) {
  const body = {
    key,
    amount: 1,
    gameServerId,
    moduleId,
    expiresAt: new Date(Date.now() + Math.max(ttlMs, 1000)).toISOString(),
  };
  if (playerId) body.playerId = playerId;
  const res = await takaro.variable.variableControllerIncrement(body);
  return Number(res.data.data.value) === 1;
}

function gateKeyPart(value) {
  return String(value ?? '')
    .replace(/[^A-Za-z0-9:._-]/g, '_')
    .slice(0, 60);
}

/**
 * True when this event has not been handled before. The same event delivered twice (same player, same
 * event timestamp) is handled once, so points and currency are never paid twice for it.
 * An event without a timestamp cannot be told apart and is always handled.
 */
export async function claimEvent(gameServerId, moduleId, playerId, kind, eventData, extra = '') {
  const ts = eventData && eventData.timestamp;
  if (!ts) return true;
  const key = `kt_ev:${kind}:${gateKeyPart(ts)}${extra ? `:${gateKeyPart(extra)}` : ''}`;
  return firstTime(gameServerId, moduleId, playerId, key, EVENT_GATE_TTL_MS);
}

/**
 * Books one kill on `stats` (not saved here) and works out the bonuses.
 * killType 'pvp' or 'mob'. With streakKillTypes 'pvp' a mob kill leaves the streak alone.
 * Streak bonuses (every-N bonus and named streak bonus) are only added to stats.points after
 * `claimMilestone` says this kill owns the milestone.
 */
export function recordKill(stats, killType, config, basePoints, multiplier) {
  stats.kills += 1;
  if (killType === 'pvp') {
    stats.pvpKills += 1;
  } else {
    stats.mobKills += 1;
  }

  const pointsEarned = basePoints * multiplier;
  stats.points += pointsEarned;

  const countsForStreak = killType === 'pvp' || config.streakKillTypes !== 'pvp';
  let bonusAwarded = 0;
  let namedStreak = null;
  if (countsForStreak) {
    stats.currentStreak += 1;
    if (stats.currentStreak > stats.bestStreak) {
      stats.bestStreak = stats.currentStreak;
    }
    const streakInterval = config.streakBonusInterval;
    if (streakInterval > 0 && stats.currentStreak % streakInterval === 0) {
      bonusAwarded = config.streakBonusPoints;
    }
    namedStreak = (config.namedStreaks || []).find((s) => s.kills === stats.currentStreak) || null;
  }

  return { pointsEarned, bonusAwarded, namedStreak, countsForStreak };
}

/**
 * Settles the streak milestone of a kill booked with recordKill. Two kills handled at the same time can
 * both see the same streak value; the atomic gate lets only one of them have the bonus and the broadcast.
 * Returns { bonusAwarded, namedStreak, namedBonus } with zeros/null for the kill that lost.
 */
export async function claimMilestone(gameServerId, moduleId, playerId, stats, kill) {
  const none = { bonusAwarded: 0, namedStreak: null, namedBonus: 0 };
  if (!(kill.bonusAwarded > 0) && !kill.namedStreak) return none;
  let won;
  try {
    won = await firstTime(gameServerId, moduleId, playerId, `kt_ms:${stats.deaths}:${stats.currentStreak}`, MILESTONE_GATE_TTL_MS);
  } catch (err) {
    console.error(`kill-tracker: streak milestone gate failed, no streak bonus for this kill: ${err}`);
    return none;
  }
  if (!won) {
    console.log(`kill-tracker: streak ${stats.currentStreak} of player ${playerId} was already rewarded by another kill`);
    return none;
  }
  const namedBonus = kill.namedStreak ? kill.namedStreak.bonusPoints : 0;
  stats.points += kill.bonusAwarded + namedBonus;
  return { bonusAwarded: kill.bonusAwarded, namedStreak: kill.namedStreak, namedBonus };
}

/** Points for ending a streak of `endedStreak` kills: flat + per streak kill, capped, never negative. */
export function shutdownBonus(config, endedStreak) {
  if (!config.shutdownEnabled || !config.streakResetOnDeath) return 0;
  if (!(endedStreak >= config.shutdownMinStreak)) return 0;
  const raw = config.shutdownBonusPoints + config.shutdownBonusPerKill * endedStreak;
  return Math.max(0, Math.min(raw, config.shutdownBonusMax));
}

/**
 * Atomic claim of a shutdown. False when this killer already ended a streak of this victim inside the
 * cooldown (stops two players feeding each other streaks), or when the same death is handled twice.
 */
export async function claimShutdown(gameServerId, moduleId, killerPlayerId, victimPlayerId, config) {
  const cooldownMs = config.shutdownCooldownMinutes * 60 * 1000;
  if (cooldownMs > 0) {
    const free = await firstTime(gameServerId, moduleId, killerPlayerId, `kt_sd:${victimPlayerId}`, cooldownMs);
    if (!free) {
      console.log(`kill-tracker: shutdown of ${victimPlayerId} by ${killerPlayerId} is inside the cooldown, no bonus`);
      return false;
    }
  }
  return firstTime(gameServerId, moduleId, victimPlayerId, 'kt_sdv', SHUTDOWN_VICTIM_GATE_TTL_MS);
}

export async function getSettings(gameServerId) {
  const read = async (key, fallback) => {
    try {
      const res = await takaro.settings.settingsControllerGetOne(key, gameServerId);
      return (res.data.data && res.data.data.value) || fallback;
    } catch (err) {
      console.error(`kill-tracker: could not read setting ${key}: ${err}`);
      return fallback;
    }
  };
  return { prefix: await read('commandPrefix', '/'), currency: await read('currencyName', 'coins') };
}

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
