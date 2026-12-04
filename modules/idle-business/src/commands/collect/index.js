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
    const paid = await payPlayer(pog.playerId, amount, 'collect');
    if (paid === 'refused') {
      // Clearly not paid: put the earnings back.
      try {
        await addPending(gameServerId, mod.moduleId, pog.playerId, amount);
      } catch (err) {
        console.error(`idle-business: NOT RESTORED, fix by hand: ${amount} uncollected for ${pog.playerId}: ${err?.message ?? err}`);
        throw new TakaroUserError('Paying out failed and your earnings could not be put back. Please tell an admin.');
      }
      throw new TakaroUserError('Paying out failed. Your earnings are kept, try again later.');
    }
    if (paid === 'unknown') {
      // May have arrived: putting it back could pay twice. An admin checks by hand.
      console.error(`idle-business: CHECK BY HAND: collect of ${amount} for ${pog.playerId} unclear, balance kept at 0`);
      throw new TakaroUserError('The payout did not finish cleanly. Check your wallet, if the money did not arrive tell an admin.');
    }
    return amount;
  });

  await pog.pm(`You collected ${money(paid, currencyName)} from your businesses.`);
}

await main();
