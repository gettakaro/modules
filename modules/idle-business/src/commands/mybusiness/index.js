import { data } from '@takaro/helpers';
import {
  loadContext,
  requireUse,
  businessTypes,
  loadOwned,
  loadPending,
  vipBonus,
  incomePerInterval,
  entryIncome,
  upgradeCost,
  capFor,
  formatMinutes,
  formatAmount,
  money,
} from './ib-helpers.js';

async function main() {
  const { pog, module: mod } = data;
  const cfg = mod.userConfig;
  const { prefix, currencyName } = await loadContext();
  requireUse(pog);

  const types = businessTypes(cfg);
  const [{ owned }, pending] = await Promise.all([loadOwned(pog.playerId), loadPending(pog.playerId)]);
  const entries = Object.entries(owned.businesses);
  const bonus = vipBonus(pog);
  const income = incomePerInterval(types, owned, bonus);
  const cap = capFor(income, cfg);

  if (!entries.length) {
    await pog.pm(`You own no businesses yet. Type ${prefix}businesses to see what you can buy.`);
  } else {
    const vip = bonus ? ` (VIP +${bonus}%)` : '';
    await pog.pm(`Your businesses earn ${money(income, currencyName)} every ${formatMinutes(cfg.incomeIntervalMinutes)} online${vip}:`);
    for (const [key, b] of entries) {
      const type = types.find((t) => t.key === key);
      if (!type) {
        await pog.pm(`- ${b.name}: closed down, earns nothing. Sell it with ${prefix}sellbusiness ${b.name}`);
        continue;
      }
      const next = b.level < type.maxLevel ? upgradeCost(type, b.level) : null;
      const up = next === null ? 'max level' : `upgrade ${money(next, currencyName)}`;
      await pog.pm(`- ${type.name}: level ${b.level}/${type.maxLevel}, earns ${formatAmount(entryIncome(types, key, b))}, ${up}`);
    }
  }
  if (pending > 0 || entries.length) {
    const full = cap > 0 && pending >= cap ? ' Full! ' : ' ';
    await pog.pm(`Uncollected: ${money(pending, currencyName)} of max ${money(Math.max(cap, pending), currencyName)}.${full}Type ${prefix}collect`);
  }
}

await main();
