import { data, takaro } from '@takaro/helpers';
import { handleKill } from './wager-helpers.js';

async function main() {
  const { gameServerId, eventData, player } = data;
  const attacker = eventData && eventData.attacker;
  if (!player || !attacker || !attacker.gameId) return; // PvE death, or a game that reports kills only in the log
  if (attacker.gameId === (eventData.player && eventData.player.gameId)) return; // self-kill

  const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
    filters: { gameServerId: [gameServerId], gameId: [attacker.gameId] },
  });
  const killer = res.data.data[0];
  if (!killer) return;
  await handleKill(player.id, killer.playerId);
}

await main();
