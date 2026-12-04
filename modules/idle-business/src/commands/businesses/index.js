import { data, TakaroUserError } from '@takaro/helpers';
import { loadContext, requireUse, businessTypes, formatMinutes, formatAmount, money } from './ib-helpers.js';

async function main() {
  const { pog, module: mod } = data;
  const cfg = mod.userConfig;
  const { prefix, currencyName } = await loadContext();
  requireUse(pog);

  const types = businessTypes(cfg);
  if (!types.length) throw new TakaroUserError('No businesses are for sale yet. Ask an admin to set some up.');

  await pog.pm(`Businesses for sale (they earn every ${formatMinutes(cfg.incomeIntervalMinutes)} while you are online):`);
  for (const [i, t] of types.entries()) {
    await pog.pm(`${i + 1}. ${t.name}: ${money(t.buyPrice, currencyName)}, earns ${formatAmount(t.income)} per level, max level ${t.maxLevel}`);
  }
  await pog.pm(`Buy one with ${prefix}buybusiness <name or number>. Your businesses: ${prefix}mybusiness`);
}

await main();
