import { data } from '@takaro/helpers';
import {
  loadContext,
  money,
  safeAmount,
  pmPlayer,
  broadcast,
  pay,
  allMarriages,
  daysMarried,
  anniversaryFor,
  claimAnniversary,
  getCouple,
  freshPog,
} from './marriage-helpers.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

async function main() {
  const cfg = data.module.userConfig;
  const { currencyName, economy } = await loadContext();
  const rows = await allMarriages();
  const byPlayer = new Map(rows.map((r) => [r.playerId, r]));

  for (const side of rows) {
    // Each couple once: from the side with the lower id, and only when both sides point at each other.
    if (!(side.playerId < side.partnerId)) continue;
    const other = byPlayer.get(side.partnerId);
    if (!other || other.partnerId !== side.playerId || other.since !== side.since) continue;

    const day = daysMarried(side.since);
    const rule = anniversaryFor(day);
    if (!rule) continue;
    // Read again just before paying: the list above may be minutes old (a divorce since then pays nothing).
    const now = await getCouple(side.playerId);
    if (!now || now.partnerId !== side.partnerId || now.since !== side.since) continue;
    // Both players must still exist on this server, or nobody is paid.
    const pogs = await Promise.all([freshPog(side.playerId), freshPog(side.partnerId)]).catch(() => null);
    if (!pogs || !pogs[0]?.id || !pogs[1]?.id) continue;
    // Atomic claim per couple and day: a second run (or a parallel one) the same day pays nothing.
    if (!(await claimAnniversary(side.playerId, side.since, day))) continue;

    const bonus = economy ? safeAmount(rule.bonus) : 0;
    const names = { a: other.partnerName, b: side.partnerName };
    if (bonus > 0) {
      await pay(side.playerId, bonus, `anniversary day ${day}`);
      await pay(side.partnerId, bonus, `anniversary day ${day}`);
    }
    const gift = bonus > 0 ? ` You both get ${money(bonus, currencyName)}.` : '';
    await pmPlayer(side.playerId, `Happy anniversary! You and ${names.b} are married ${plural(day, 'day')}.${gift}`);
    await pmPlayer(side.partnerId, `Happy anniversary! You and ${names.a} are married ${plural(day, 'day')}.${gift}`);
    if (cfg.announceAnniversaries) {
      const giftAll = bonus > 0 ? ` They both get ${money(bonus, currencyName)}.` : '';
      const [first, second] = [names.a, names.b].sort((x, y) => x.localeCompare(y));
      await broadcast(`${first} and ${second} celebrate ${plural(day, 'day')} of marriage!${giftAll}`);
    }
  }
}

await main();
