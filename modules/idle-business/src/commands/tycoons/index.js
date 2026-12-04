import { data } from '@takaro/helpers';
import { loadContext, requireUse, allOwnedRows, parseOwned, totalInvested, money } from './ib-helpers.js';

async function main() {
  const { pog, module: mod } = data;
  const cfg = mod.userConfig;
  const { prefix, currencyName } = await loadContext();
  requireUse(pog);

  const ranked = (await allOwnedRows())
    .map((row) => {
      const owned = parseOwned(row);
      return {
        playerId: row.playerId,
        name: owned.name || 'Unknown',
        invested: totalInvested(owned),
        count: Object.keys(owned.businesses).length,
      };
    })
    .filter((r) => r.playerId && r.count > 0 && r.invested > 0)
    .sort((a, b) => b.invested - a.invested || a.name.localeCompare(b.name));

  if (!ranked.length) {
    await pog.pm(`No tycoons yet. Be the first: ${prefix}businesses`);
    return;
  }

  await pog.pm('Top tycoons (total invested in businesses):');
  for (const [i, r] of ranked.slice(0, cfg.leaderboardSize).entries()) {
    await pog.pm(`${i + 1}. ${r.name}: ${money(r.invested, currencyName)}, ${r.count} business${r.count === 1 ? '' : 'es'}`);
  }
  const mine = ranked.findIndex((r) => r.playerId === pog.playerId);
  if (mine >= cfg.leaderboardSize) {
    await pog.pm(`You are #${mine + 1} with ${money(ranked[mine].invested, currencyName)}.`);
  }
}

await main();
