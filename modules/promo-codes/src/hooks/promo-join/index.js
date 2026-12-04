import { data } from '@takaro/helpers';
import { deliverPending } from './promo-helpers.js';

async function main() {
  const { gameServerId, player, pog, module: mod } = data;
  const playerId = pog?.playerId ?? player?.id;
  if (!playerId) return;
  const result = await deliverPending(gameServerId, mod.moduleId, playerId, Date.now());
  if (result.delivered > 0 && pog) {
    await pog.pm(`Promo code: ${result.delivered} item(s) that were waiting for you have been given.`);
  }
  if (result.requeued > 0 && pog) {
    await pog.pm(`Promo code: ${result.requeued} item(s) still could not be given. We try again next time you join.`);
  }
  if (result.dropped > 0 && pog) {
    await pog.pm(`Promo code: ${result.dropped} item(s) could not be given. Please tell an admin.`);
  }
}

await main();
