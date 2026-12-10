import { data, takaro } from '@takaro/helpers';
import { createContext, addStat, countPvpKill } from './ach-helpers.js';

async function main() {
  const { player, eventData, gameServerId } = data;
  if (!player) return;
  const ctx = createContext(data);
  await addStat(ctx, player.id, 'deaths', 1, { pog: data.pog });

  // PvP: only when the game reports a player attacker (7 Days to Die does not send one here).
  const attacker = eventData?.attacker;
  if (!attacker || !attacker.gameId) return;
  if (attacker.gameId === (eventData.player?.gameId ?? data.pog?.gameId)) return;
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
    filters: { gameServerId: [gameServerId], gameId: [String(attacker.gameId)] },
  });
  const killer = res.data.data[0];
  if (!killer || killer.playerId === player.id) return;
  if (!(await countPvpKill(ctx, killer.playerId, player.id, killer))) {
    console.log('achievements: PvP kill on the same victim inside the cooldown, not counted');
  }
}

await main();
