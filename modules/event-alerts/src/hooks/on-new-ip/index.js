import { data } from '@takaro/helpers';
import { routeAlert, isHidden, maskIp, tag } from './ea-helpers.js';

async function main() {
  const { gameServerId, player, pog, eventData, module: mod } = data;
  const userConfig = mod.userConfig;
  const ip = eventData && eventData.ip;
  if (!player || !ip) {
    console.log('event-alerts: new-IP event without a player or IP, skipping');
    return;
  }
  if (isHidden(pog, mod.moduleId)) {
    console.log(`event-alerts: ${player.name} is hidden, no new-IP alert`);
    return;
  }
  const values = {
    player: player.name,
    ip: maskIp(ip, userConfig.showFullIp),
    country: eventData.country || 'unknown',
    city: eventData.city || 'unknown',
  };
  // Takaro sometimes sends the same new-IP event 2-3 times with different timestamps: key on (a tag of) the IP.
  await routeAlert({
    key: 'newIp',
    gameServerId,
    moduleId: mod.moduleId,
    userConfig,
    playerId: player.id,
    eventId: `${player.id}:ip:${tag(ip)}`,
    values,
  });
}

await main();
