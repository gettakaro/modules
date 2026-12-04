import { data } from '@takaro/helpers';
import { readConfig, loadContext, requireUse, money, formatDuration, listDuels, payoutOf } from './wager-helpers.js';

async function main() {
  const { pog } = data;
  requireUse(pog);
  const cfg = readConfig(data.module);
  const { prefix, currency } = await loadContext(false);
  const now = Date.now();

  const duels = (await listDuels()).filter((d) => d.challengerId === pog.playerId || d.targetId === pog.playerId);
  if (duels.length === 0) {
    await pog.pm(`You have no wager duel. Challenge someone with ${prefix}wager <player> <amount>.`);
    return;
  }

  for (const d of duels) {
    const mine = d.challengerId === pog.playerId;
    const other = mine ? d.targetName : d.challengerName;
    if (d.status === 'pending') {
      const left = formatDuration(Math.max(0, new Date(d.acceptBy).getTime() - now));
      await pog.pm(
        mine
          ? `Waiting for ${other} to accept your ${money(d.stake, currency)} wager (${left} left). ${prefix}cancelwager to cancel.`
          : `${other} challenged you for ${money(d.stake, currency)} (${left} left). ${prefix}acceptwager or ${prefix}declinewager.`,
      );
    } else {
      const left = formatDuration(Math.max(0, new Date(d.fightEndsAt).getTime() - now));
      const { payout } = payoutOf(d.stake, cfg.houseCutPercent);
      await pog.pm(`Duel vs ${other}: stake ${money(d.stake, currency)} each, winner gets ${money(payout, currency)}. ${left} left to fight.`);
    }
  }
}

await main();
