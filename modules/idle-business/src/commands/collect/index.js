import { data, TakaroUserError } from '@takaro/helpers';
import { loadContext, requireUse, withLock, loadPending, addPending, payPlayer, money } from './ib-helpers.js';

async function main() {
  const { pog, module: mod, gameServerId } = data;
  const { currencyName } = await loadContext();
  requireUse(pog);

  const paid = await withLock(pog.playerId, async () => {
    const amount = await loadPending(pog.playerId);
    if (amount <= 0) throw new TakaroUserError('Nothing to collect yet. Your businesses earn while you are online.');

    // Take the amount off the balance first (atomic), then pay. Income the cron adds meanwhile stays.
    const after = await addPending(gameServerId, mod.moduleId, pog.playerId, -amount);
    if (!Number.isFinite(after) || after < 0) {
      await addPending(gameServerId, mod.moduleId, pog.playerId, amount);
      throw new TakaroUserError('Your earnings are busy, try again in a moment.');
    }
    if (!(await payPlayer(pog.playerId, amount, 'collect'))) {
      await addPending(gameServerId, mod.moduleId, pog.playerId, amount);
      throw new TakaroUserError('Paying out failed. Your earnings are kept, try again later.');
    }
    return amount;
  });

  await pog.pm(`You collected ${money(paid, currencyName)} from your businesses.`);
}

await main();
