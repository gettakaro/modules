import { data, TakaroUserError } from '@takaro/helpers';
import {
  loadContext,
  requireUse,
  businessTypes,
  typedName,
  resolve,
  keyOf,
  withLock,
  loadOwned,
  saveOwned,
  payPlayer,
  percentOf,
  money,
} from './ib-helpers.js';

const CONFIRM = /\s+(confirm|yes)$/i;

async function main() {
  const { pog, player, module: mod, arguments: args, chatMessage } = data;
  const cfg = mod.userConfig;
  const { prefix, currencyName } = await loadContext();
  requireUse(pog);

  // Current businesses first (so list numbers match businesses), then ones removed from the config.
  const { owned: preview } = await loadOwned(pog.playerId);
  const types = businessTypes(cfg);
  const list = [...types];
  for (const [key, b] of Object.entries(preview.businesses)) {
    if (!list.some((t) => t.key === key)) list.push({ key, name: b.name });
  }

  // "confirm" / "yes" at the end confirms, unless it is part of a business name ("Oh Yes").
  let typed = typedName(chatMessage, args, prefix);
  const rest = typed.replace(CONFIRM, '');
  const confirmed = rest !== typed && rest.trim() !== '' && !list.some((t) => t.key === keyOf(typed));
  if (confirmed) typed = rest;
  const target = resolve(list, typed, prefix);

  if (!confirmed) {
    const b = preview.businesses[target.key];
    if (!b) throw new TakaroUserError(`You do not own a ${target.name}.`);
    const refund = percentOf(b.invested, cfg.sellRefundPercent);
    await pog.pm(`Selling your ${b.name} (level ${b.level}) pays you ${money(refund, currencyName)}.`);
    await pog.pm(`To sell, type ${prefix}sellbusiness ${b.name} confirm`);
    return;
  }

  const sold = await withLock(pog.playerId, async () => {
    // Read again under the lock: the preview may be stale.
    const entry = await loadOwned(pog.playerId);
    const b = entry.owned.businesses[target.key];
    if (!b) throw new TakaroUserError(`You do not own a ${target.name}.`);
    const refund = percentOf(b.invested, cfg.sellRefundPercent);

    // Remove the business first, then pay: a failed save never pays out.
    delete entry.owned.businesses[target.key];
    entry.owned.name = player.name;
    await saveOwned(pog.playerId, entry);

    const paid = await payPlayer(pog.playerId, refund, `sale of ${b.name}`);
    if (paid === 'unknown') {
      // May have arrived: giving the business back could pay twice. An admin checks by hand.
      console.error(`idle-business: CHECK BY HAND: sale of ${b.name} (${refund}) for ${pog.playerId} unclear, business stays sold`);
      throw new TakaroUserError('The sale did not finish cleanly. Check your wallet, if the money did not arrive tell an admin.');
    }
    if (paid === 'refused') {
      entry.owned.businesses[target.key] = b;
      try {
        await saveOwned(pog.playerId, entry);
      } catch (err) {
        console.error(`idle-business: NOT RESTORED, fix by hand: ${b.name} level ${b.level} for ${pog.playerId}: ${err?.message ?? err}`);
        throw new TakaroUserError('Selling failed and your business could not be given back. Please tell an admin.');
      }
      throw new TakaroUserError('Selling failed. You still own your business, try again later.');
    }
    return { b, refund };
  });

  await pog.pm(`You sold your ${sold.b.name} for ${money(sold.refund, currencyName)}.`);
}

await main();
