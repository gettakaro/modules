import { data, takaro } from '@takaro/helpers';
import { claimBounty } from './bounty-helpers.js';

// 7 Days to Die also sends every chat line as a log line: a player could type a fake kill message.
// Anchored to the start, so a player name that contains this text cannot hide a real kill line.
const CHAT_LINE = /^(?:\S+ \S+ INF )?(?:Chat handled by mod '[^']*': )?Chat \(from '/;

// Anchored: a log line that only quotes a kill message must never match.
const DEFAULT_KILL_LOG_PATTERN = "^(?:\\S+ \\S+ INF )?GMSG: Player '(?<victim>.+)' killed by '(?<killer>.+)'$";
// The unanchored default of 1.0.0, still stored in the config of existing installs.
const OLD_DEFAULT_KILL_LOG_PATTERN = "GMSG: Player '(?<victim>.+)' killed by '(?<killer>.+)'";

function killLogPattern(mod) {
  const value = mod.userConfig && mod.userConfig.killLogPattern;
  if (typeof value !== 'string') return DEFAULT_KILL_LOG_PATTERN;
  return value === OLD_DEFAULT_KILL_LOG_PATTERN ? DEFAULT_KILL_LOG_PATTERN : value;
}

/** The online players on this game server, as POGs with their name. Both killer and victim are online at kill time. */
async function onlinePlayers(gameServerId) {
  const pogs = [];
  for (let page = 0; ; page++) {
    const batch = (
      await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
        filters: { gameServerId: [gameServerId], online: [true] },
        limit: 100,
        page,
      })
    ).data.data;
    pogs.push(...batch);
    if (batch.length < 100) break;
  }
  if (!pogs.length) return [];
  const names = new Map();
  for (let i = 0; i < pogs.length; i += 100) {
    const ids = pogs.slice(i, i + 100).map((p) => p.playerId);
    const players = (await takaro.player.playerControllerSearch({ filters: { id: ids }, limit: ids.length })).data.data;
    for (const p of players) names.set(p.id, p.name);
  }
  return pogs.map((pog) => ({ pog, name: names.get(pog.playerId) }));
}

async function main() {
  const { gameServerId, eventData, module: mod } = data;
  const pattern = killLogPattern(mod);
  const msg = ((eventData && eventData.msg) || '').trim();
  if (!pattern || !msg || CHAT_LINE.test(msg)) return;

  let match;
  try {
    match = new RegExp(pattern).exec(msg);
  } catch (err) {
    console.error(`bounties: killLogPattern is not a valid regular expression: ${err}`);
    return;
  }
  if (!match || !match.groups || !match.groups.victim || !match.groups.killer) return;

  const victimName = match.groups.victim.trim();
  const killerName = match.groups.killer.trim();
  if (victimName === killerName) return;

  const online = await onlinePlayers(gameServerId);
  const victims = online.filter((p) => p.name === victimName).map((p) => p.pog);
  const killers = online.filter((p) => p.name === killerName).map((p) => p.pog);
  if (!victims.length || !killers.length) {
    // "killed by" also matches PvE lines on some games; only player-on-player kills count.
    console.log(`bounties: log kill "${killerName}" -> "${victimName}" is not between two online players`);
    return;
  }
  if (victims.length > 1 || killers.length > 1) {
    // The log line only has names: with two online players of the same name we cannot tell who died or who to pay.
    console.log(`bounties: log kill "${killerName}" -> "${victimName}" is ambiguous (two online players share a name), no claim`);
    return;
  }

  const [victim, killer] = [victims[0], killers[0]];
  await claimBounty({
    gameServerId,
    mod,
    victimPlayerId: victim.playerId,
    killerPlayerId: killer.playerId,
    killerGameId: killer.gameId,
  });
}

await main();
