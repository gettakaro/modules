import { data } from '@takaro/helpers';
import { routeAlert, eventIdOf } from './ea-helpers.js';

async function main() {
  const { gameServerId, player, eventData, module: mod } = data;
  if (!player) {
    console.log('event-alerts: kick event without a player, skipping');
    return;
  }
  const values = { player: player.name, reason: (eventData && eventData.reason) || 'no reason given' };
  await routeAlert({
    key: 'kick',
    gameServerId,
    moduleId: mod.moduleId,
    userConfig: mod.userConfig,
    playerId: player.id,
    eventId: eventIdOf(player.id, eventData),
    values,
  });
}

await main();
