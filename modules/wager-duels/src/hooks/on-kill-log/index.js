import { data, takaro } from '@takaro/helpers';
import { readConfig, handleKill } from './wager-helpers.js';

/** The player with this exact name who has played on this game server, or null. */
async function findPlayerOnServer(gameServerId, name) {
  const players = (await takaro.player.playerControllerSearch({ filters: { name: [name] }, limit: 10 })).data.data;
  for (const p of players) {
    const pogs = (
      await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
        filters: { gameServerId: [gameServerId], playerId: [p.id] },
      })
    ).data.data;
    if (pogs[0]) return pogs[0];
  }
  return null;
}

async function main() {
  const { gameServerId, eventData, module: mod } = data;
  const pattern = readConfig(mod).killLogPattern;
  const msg = (eventData && eventData.msg) || '';
  if (!pattern || !msg) return;

  let match;
  try {
    match = new RegExp(pattern).exec(msg);
  } catch (err) {
    console.error(`wager-duels: killLogPattern is not a valid regular expression: ${err}`);
    return;
  }
  if (!match || !match.groups || !match.groups.victim || !match.groups.killer) return;
  const victimName = match.groups.victim.trim();
  const killerName = match.groups.killer.trim();
  if (victimName === killerName) return;

  const victim = await findPlayerOnServer(gameServerId, victimName);
  const killer = victim ? await findPlayerOnServer(gameServerId, killerName) : null;
  if (!victim || !killer) return; // "killed by" also matches PvE lines; only player-on-player kills count
  await handleKill(victim.playerId, killer.playerId);
}

await main();
