import { data, TakaroUserError, checkPermission } from '@takaro/helpers';
import {
  MANAGE_PERMISSION,
  loadContext,
  lastRun,
  preview,
  owedToFund,
  upcomingRun,
  formatMoment,
  fmt,
  findCommunityFund,
} from './wealth-tax-helpers.js';

async function main() {
  const startedMs = Date.now();
  const { pog } = data;
  if (!checkPermission(pog, MANAGE_PERMISSION)) {
    throw new TakaroUserError('You do not have permission to manage the wealth tax.');
  }
  const ctx = await loadContext();
  const c = ctx.cfg;
  if (!ctx.economyOn) await pog.pm('Note: the economy is turned off, so no tax is collected.');
  if (c.rateBp <= 0) await pog.pm('Note: the rate is 0%, so no tax is collected.');

  const run = await lastRun();
  if (run) {
    const where = run.destination === 'communityFund' ? 'community fund' : run.fellBack ? 'burned (community fund not installed)' : 'burned';
    const unclear = run.unclear > 0 ? ` ${run.unclear} unclear deduction(s), see the logs.` : '';
    await pog.pm(`Last run ${run.week}: ${fmt(run.total)} ${ctx.currency} from ${run.count} players, ${where}.${unclear}`);
  } else {
    await pog.pm('No wealth tax run yet.');
  }

  const now = new Date();
  const upcoming = await upcomingRun(now, c);
  await pog.pm(`Next run: ${formatMoment(upcoming.moment)}${upcoming.pending ? ' (running now)' : ''}.`);

  if (c.destination === 'communityFund' && (await findCommunityFund()) === null) {
    await pog.pm('The community-fund module is not installed or is disabled: the tax will be burned.');
  }
  const owed = await owedToFund();
  if (owed > 0) await pog.pm(`Owed to the community fund, paid at the next run: ${fmt(owed)} ${ctx.currency}.`);

  const p = await preview(ctx, now, startedMs);
  const more = p.truncated ? ' (not every player checked)' : '';
  await pog.pm(`Preview if it ran now: ${fmt(p.total)} ${ctx.currency} from ${p.players} players${more}. Exempt and inactive players are left out.`);
}

await main();
