import { data, TakaroUserError } from '@takaro/helpers';
import {
  loadContext,
  taxFor,
  rateText,
  upcomingRun,
  formatMoment,
  formatDuration,
  fmt,
  isExempt,
  findCommunityFund,
} from './wealth-tax-helpers.js';

async function main() {
  const { pog } = data;
  const ctx = await loadContext();
  const c = ctx.cfg;
  if (!ctx.economyOn) throw new TakaroUserError('The economy is turned off on this server, so there is no wealth tax.');
  if (c.rateBp <= 0) {
    await pog.pm('The wealth tax is turned off on this server (rate 0%).');
    return;
  }

  const now = new Date();
  const { moment: next, pending } = await upcomingRun(now, c);
  const capText = c.cap > 0 ? `, max ${fmt(c.cap)} per week` : '';
  await pog.pm(`Wealth tax: ${rateText(c)}% of your ${ctx.currency} above ${fmt(c.threshold)}${capText}.`);

  let where = 'The money is removed from the economy.';
  if (c.destination === 'communityFund') {
    const fund = await findCommunityFund();
    where = fund === null ? 'The money is removed from the economy (no active community fund on this server).' : 'The money goes to the community fund.';
  }
  const when = pending ? `${formatMoment(next)} (running now)` : `${formatMoment(next)} (in ${formatDuration(next.getTime() - now.getTime())})`;
  await pog.pm(`Next run: ${when}. ${where}`);

  const balance = Math.floor(Number(pog.currency) || 0);
  if (isExempt(pog)) {
    await pog.pm(`You have ${fmt(balance)} ${ctx.currency}. You are exempt from the wealth tax.`);
    return;
  }
  const tax = taxFor(balance, c);
  if (tax < 1) {
    await pog.pm(`You have ${fmt(balance)} ${ctx.currency}. You pay no tax at this balance.`);
    return;
  }
  await pog.pm(`You have ${fmt(balance)} ${ctx.currency}. At this balance your tax would be ${fmt(tax)}.`);
}

await main();
