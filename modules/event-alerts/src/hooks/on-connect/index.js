import { data } from '@takaro/helpers';
import { routeAlert, eventConfig, isHidden, isFreshPog, firstTime, eventIdOf, DUPLICATE_WINDOW_MS } from './ea-helpers.js';

// Longer than the 10-minute 'fresh player' window; short so new players do not pile up variables.
const FIRST_JOIN_MEMORY_MS = 60 * 60 * 1000;

async function main() {
  const { gameServerId, player, pog, eventData, module: mod } = data;
  const userConfig = mod.userConfig;
  const moduleId = mod.moduleId;
  if (!player) {
    console.log('event-alerts: connect event without a player, skipping');
    return;
  }
  const firstJoinOn = eventConfig(userConfig, 'firstJoin').enabled;
  if (!firstJoinOn && !eventConfig(userConfig, 'join').enabled) return;
  if (isHidden(pog, mod.moduleId)) {
    console.log(`event-alerts: ${player.name} is hidden, no join alert`);
    return;
  }

  // One alert per connection, also when Takaro runs this hook twice for the same event.
  const eventId = eventIdOf(player.id, eventData);
  if (eventId && !(await firstTime(`ea_once:connect:${eventId}`, { gameServerId, moduleId }, DUPLICATE_WINDOW_MS))) {
    console.log(`event-alerts: connect ${eventId} was already handled, skipping`);
    return;
  }

  const values = { player: player.name };
  // A new player on this server: Takaro created the player-on-server record moments ago.
  if (firstJoinOn && isFreshPog(pog, Date.now())) {
    if (await firstTime('ea_first', { gameServerId, playerId: player.id, moduleId }, FIRST_JOIN_MEMORY_MS)) {
      const res = await routeAlert({ key: 'firstJoin', gameServerId, moduleId, userConfig, playerId: player.id, values });
      // Only when first-join has no target does the normal join alert take over (a muted one stays muted).
      if (!res || res.skipped !== 'no-target') return;
    }
  }
  await routeAlert({ key: 'join', gameServerId, moduleId, userConfig, playerId: player.id, values });
}

await main();
