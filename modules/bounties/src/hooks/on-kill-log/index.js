import { data, takaro } from '@takaro/helpers';
import { claimBounty } from './bounty-helpers.js';

// 7 Days to Die also sends every chat line as a log line: a player could type a fake kill message.
const CHAT_LINE = /Chat \(from '/;

// Anchored: a log line that only quotes a kill message must never match.
const DEFAULT_KILL_LOG_PATTERN = "^(?:\\S+ \\S+ INF )?GMSG: Player '(?<victim>.+)' killed by '(?<killer>.+)'$";
// The unanchored default of 1.0.0, still stored in the config of existing installs.
const OLD_DEFAULT_KILL_LOG_PATTERN = "GMSG: Player '(?<victim>.+)' killed by '(?<killer>.+)'";

function killLogPattern(mod) {
  const value = mod.userConfig && mod.userConfig.killLogPattern;
  if (typeof value !== 'string') return DEFAULT_KILL_LOG_PATTERN;
  return value === OLD_DEFAULT_KILL_LOG_PATTERN ? DEFAULT_KILL_LOG_PATTERN : value;
}

/** Every player with this exact name who has played on this game server (names are not unique). */
async function findPlayersOnServer(gameServerId, name) {
  const players = (await takaro.player.playerControllerSearch({ filters: { name: [name] }, limit: 20 })).data.data;
  const found = [];
  for (const p of players) {
    if (p.name !== name) continue;
    const pogs = (
      await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
        filters: { gameServerId: [gameServerId], playerId: [p.id] },
      })
    ).data.data;
    if (pogs[0]) found.push(pogs[0]);
  }
  return found;
}

async function main() {
  const { gameServerId, eventData, module: mod } = data;
  const pattern = killLogPattern(mod);
  const msg = (eventData && eventData.msg) || '';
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

  const victims = await findPlayersOnServer(gameServerId, victimName);
  const killers = victims.length ? await findPlayersOnServer(gameServerId, killerName) : [];
  if (!victims.length || !killers.length) {
    // "killed by" also matches PvE lines on some games; only player-on-player kills count.
    console.log(`bounties: log kill "${killerName}" -> "${victimName}" is not between two known players`);
    return;
  }
  if (victims.length > 1 || killers.length > 1) {
    // The log line only has names: with two players of the same name we cannot tell who died or who to pay.
    console.log(`bounties: log kill "${killerName}" -> "${victimName}" is ambiguous (duplicate player names), no claim`);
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
