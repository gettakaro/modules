import { data } from '@takaro/helpers';
import { routeAlert, eventIdOf } from './ea-helpers.js';

function untilText(until) {
  if (!until) return 'permanent';
  const d = new Date(until);
  if (Number.isNaN(d.getTime())) return String(until);
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

async function main() {
  const { player, eventData, module: mod } = data;
  // A global ban has no game server: Takaro runs this hook once per server where the module is installed.
  const gameServerId = data.gameServerId || mod.gameserverId;
  const userConfig = mod.userConfig;
  const moduleId = mod.moduleId;
  if (!player) {
    console.log('event-alerts: ban event without a player, skipping');
    return;
  }
  const isGlobal = Boolean(eventData && eventData.isGlobal);
  const eventId = eventIdOf(player.id, eventData);
  const values = {
    player: player.name,
    reason: (eventData && eventData.reason) || 'no reason given',
    until: untilText(eventData && eventData.until),
    scope: isGlobal ? 'all servers' : 'this server',
  };
  await routeAlert({
    key: 'ban',
    gameServerId,
    moduleId,
    userConfig,
    playerId: player.id,
    eventId,
    values,
    discordOnceKey: isGlobal && eventId ? `ea_dc:ban:${eventId}` : null,
  });
}

await main();
