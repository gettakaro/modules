import { data } from '@takaro/helpers';
import { routeAlert, eventConfig, isHidden, eventIdOf } from './ea-helpers.js';

function coord(position, axis) {
  const n = Number(position && position[axis]);
  return Number.isFinite(n) ? Math.round(n) : '?';
}

async function main() {
  const { gameServerId, player, pog, eventData, module: mod } = data;
  const userConfig = mod.userConfig;
  const moduleId = mod.moduleId;
  const victim = (eventData && eventData.player) || {};
  const name = (player && player.name) || victim.name;
  if (!name) {
    console.log('event-alerts: death event without a player, skipping');
    return;
  }
  if (isHidden(pog, mod.moduleId)) {
    console.log(`event-alerts: ${name} is hidden, no death alert`);
    return;
  }

  const attacker = eventData && eventData.attacker;
  const victimGameId = victim.gameId || (pog && pog.gameId);
  const isPvp = Boolean(attacker && attacker.gameId && victimGameId && attacker.gameId !== victimGameId);
  const position = eventData && eventData.position;
  const values = {
    player: name,
    killer: isPvp ? attacker.name || 'someone' : 'nobody',
    x: coord(position, 'x'),
    y: coord(position, 'y'),
    z: coord(position, 'z'),
  };
  const playerId = player && player.id;
  const eventId = eventIdOf(playerId, eventData);

  if (isPvp && eventConfig(userConfig, 'pvpKill').enabled) {
    await routeAlert({ key: 'pvpKill', gameServerId, moduleId, userConfig, playerId, eventId, values });
    return;
  }
  await routeAlert({ key: 'death', gameServerId, moduleId, userConfig, playerId, eventId, values });
}

await main();
