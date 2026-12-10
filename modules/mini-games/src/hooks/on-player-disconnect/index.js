import { data } from '@takaro/helpers';
import { potatoHolderLeft } from './mini-games-helpers.js';

async function main() {
  const { player, gameServerId, module: mod } = data;

  // Sessions persist across disconnect — async puzzles can be resumed on reconnect.
  console.log(`miniGames onPlayerDisconnect: player=${player?.name ?? 'unknown'} disconnected from server=${gameServerId}. Async puzzle sessions persist.`);

  // A hot potato holder who leaves can't pass it on: hand it to someone else.
  if (player?.id) {
    await potatoHolderLeft({ gameServerId, moduleId: mod.moduleId, config: mod.userConfig, playerId: player.id });
  }
}

await main();
