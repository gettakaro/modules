import { data, TakaroUserError } from '@takaro/helpers';
import {
  loadContext,
  requireUse,
  businessTypes,
  typedName,
  resolve,
  withLock,
  loadOwned,
  saveOwned,
  upgradeCost,
  charge,
  payPlayer,
  money,
  formatAmount,
} from './ib-helpers.js';

async function main() {
  const { pog, player, module: mod, arguments: args, chatMessage } = data;
  const cfg = mod.userConfig;
  const { prefix, currencyName } = await loadContext();
  requireUse(pog);

  const types = businessTypes(cfg);
  const type = resolve(types, typedName(chatMessage, args, prefix), prefix);

  const result = await withLock(pog.playerId, async () => {
    const entry = await loadOwned(pog.playerId);
    const owned = entry.owned.businesses[type.key];
    if (!owned) throw new TakaroUserError(`You do not own a ${type.name}. Buy one with ${prefix}buybusiness ${type.name}`);

    const cost = owned.level < type.maxLevel ? upgradeCost(type, owned.level) : null;
    if (cost === null) throw new TakaroUserError(`Your ${type.name} is already at the max level (${owned.level}).`);
    const invested = owned.invested + cost;
    if (!Number.isSafeInteger(invested)) throw new TakaroUserError(`Your ${type.name} cannot be upgraded further.`);

    // Charge first: the new level is only saved once the money is taken.
    await charge(pog.playerId, cost, currencyName);
    entry.owned.name = player.name;
    entry.owned.businesses[type.key] = { name: type.name, level: owned.level + 1, invested };
    try {
      await saveOwned(pog.playerId, entry);
    } catch (err) {
      console.error(`idle-business: saving the upgrade failed: ${err?.message ?? err}`);
      const refunded = await payPlayer(pog.playerId, cost, `refund failed upgrade of ${type.name}`);
      throw new TakaroUserError(
        refunded ? 'Upgrading failed. Your money was refunded, try again.' : 'Upgrading failed and the refund failed too. Please tell an admin.',
      );
    }
    return { cost, level: owned.level + 1 };
  });

  await pog.pm(`Your ${type.name} is now level ${result.level} for ${money(result.cost, currencyName)}.`);
  const next = result.level < type.maxLevel ? upgradeCost(type, result.level) : null;
  await pog.pm(
    `It earns ${formatAmount(type.income * result.level)} ${currencyName} per round.` +
      (next === null ? ' That is the max level.' : ` Next upgrade: ${money(next, currencyName)}.`),
  );
}

await main();
