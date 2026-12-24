import { data, takaro } from '@takaro/helpers';
import { createContext, loadState, pvpKill, looksLikeChat } from './sp-helpers.js';

async function main() {
  const { player, pog, eventData, gameServerId } = data;
  if (!player) return;
  const ctx = createContext(data);
  if (ctx.cfg.pvpKillXp <= 0 || looksLikeChat(eventData)) return;
  // Only when the game reports a player attacker (7 Days to Die does not send one here: the log hook covers it).
  const attacker = eventData?.attacker;
  if (!attacker || !attacker.gameId) return;
  if (String(attacker.gameId) === String(eventData.player?.gameId ?? pog?.gameId)) return;
  const { state } = await loadState(ctx);
  if (!state.current) return;
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
    filters: { gameServerId: [gameServerId], gameId: [String(attacker.gameId)] },
  });
  const killer = res.data.data[0];
  if (!killer || killer.playerId === player.id) return;
  if (!(await pvpKill(ctx, state.current, killer, player.id))) {
    console.log('season-pass: PvP kill on the same victim inside the cooldown, not counted');
  }
}

await main();
