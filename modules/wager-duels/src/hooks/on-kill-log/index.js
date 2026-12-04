import { data, takaro } from '@takaro/helpers';
import { readConfig, handleKill } from './wager-helpers.js';

// 7 Days to Die also sends every chat line as a log line: a player could type a fake kill message.
const CHAT_LINE = /Chat \(from '/;

/** Every player with this exact name who has played on this game server (names are not unique). */
async function findPlayersOnServer(gameServerId, name) {
  const players = (await takaro.player.playerControllerSearch({ filters: { name: [name] }, limit: 20 })).data.data;
  const ids = [];
  for (const p of players) {
    if (p.name !== name) continue;
    const pogs = (
      await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
        filters: { gameServerId: [gameServerId], playerId: [p.id] },
      })
    ).data.data;
    if (pogs[0]) ids.push(pogs[0].playerId);
  }
  return ids;
}

async function main() {
  const { gameServerId, eventData, module: mod } = data;
  const pattern = readConfig(mod).killLogPattern;
  const msg = (eventData && eventData.msg) || '';
  if (!pattern || !msg || CHAT_LINE.test(msg)) return;

  let match;
  try {
    match = new RegExp(pattern).exec(msg);
  } catch (err) {
    console.error(`wager-duels: killLogPattern is not a valid regular expression: ${err}`);
    return;
  }
  if (!match || !match.groups || !match.groups.victim || !match.groups.killer) return;
  const victimName = match.groups.victim;
  const killerName = match.groups.killer;
  if (victimName === killerName) return;

  const victims = await findPlayersOnServer(gameServerId, victimName);
  const killers = victims.length ? await findPlayersOnServer(gameServerId, killerName) : [];
  if (!victims.length || !killers.length) return; // "killed by" also matches PvE lines; only player-on-player kills count
  await handleKill(victims, killers);
}

await main();
