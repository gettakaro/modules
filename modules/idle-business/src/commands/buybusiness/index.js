import { data, takaro, TakaroUserError } from '@takaro/helpers';
import {
  loadContext,
  requireUse,
  businessTypes,
  typedName,
  resolve,
  withLock,
  loadOwned,
  saveAfterCharge,
  charge,
  payPlayer,
  money,
  formatAmount,
  formatMinutes,
} from './ib-helpers.js';

async function main() {
  const { pog, player, module: mod, arguments: args, chatMessage, gameServerId } = data;
  const cfg = mod.userConfig;
  const { prefix, currencyName } = await loadContext();
  requireUse(pog);

  const types = businessTypes(cfg);
  if (!types.length) throw new TakaroUserError('No businesses are for sale yet. Ask an admin to set some up.');
  const type = resolve(types, typedName(chatMessage, args, prefix), prefix);

  await withLock(pog.playerId, async () => {
    const entry = await loadOwned(pog.playerId);
    if (entry.owned.businesses[type.key]) {
      throw new TakaroUserError(`You already own a ${type.name}. Make it earn more with ${prefix}upgradebusiness ${type.name}`);
    }

    // Charge first: the business is only handed out once the money is taken.
    await charge(pog.playerId, type.buyPrice, currencyName);
    entry.owned.name = player.name;
    entry.owned.businesses[type.key] = { name: type.name, level: 1, invested: type.buyPrice };
    const saved = await saveAfterCharge(pog.playerId, entry, (o) => Boolean(o.businesses[type.key]));
    if (saved === 'unknown') {
      // The business may exist after all: no refund (it could be a free business), an admin checks.
      console.error(`idle-business: CHECK BY HAND: ${pog.playerId} paid ${type.buyPrice} for ${type.name}, save unclear`);
      throw new TakaroUserError(`Buying did not finish cleanly. Check ${prefix}mybusiness, if the ${type.name} is missing tell an admin.`);
    }
    if (saved === 'refused') {
      const refunded = await payPlayer(pog.playerId, type.buyPrice, `refund failed purchase of ${type.name}`);
      throw new TakaroUserError(
        refunded === 'paid' ? 'Buying failed. Your money was refunded, try again.' : 'Buying failed and the refund failed too. Please tell an admin.',
      );
    }
  });

  await pog.pm(`You bought a ${type.name} for ${money(type.buyPrice, currencyName)}.`);
  await pog.pm(
    `It earns ${formatAmount(type.income)} ${currencyName} every ${formatMinutes(cfg.incomeIntervalMinutes)} while you are online. Cash out with ${prefix}collect`,
  );
  if (cfg.announcePurchases) {
    try {
      await takaro.gameserver.gameServerControllerSendMessage(gameServerId, { message: `${player.name} just opened a ${type.name}!` });
    } catch (err) {
      console.log(`idle-business: announce failed: ${err?.message ?? err}`);
    }
  }
}

await main();
