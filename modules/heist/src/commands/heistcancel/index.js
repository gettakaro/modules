import { data, checkPermission, TakaroUserError } from '@takaro/helpers';
import { allHeists, resolveHeist, getSetting, normalizeConfig, MANAGE_PERMISSION } from './heist-helpers.js';

async function main() {
  const { pog, module: mod } = data;
  if (!checkPermission(pog, MANAGE_PERMISSION)) {
    throw new TakaroUserError('You do not have permission to call off heists.');
  }
  // Only heists without an outcome: one that already happened is settled by the cron job as decided.
  const open = (await allHeists()).filter((h) => !h.outcome);
  if (!open.length) throw new TakaroUserError('There is no heist to call off.');
  const ctx = { currencyName: await getSetting('currencyName', 'coins') };
  let cancelled = 0;
  for (const heist of open) {
    const result = await resolveHeist(heist, normalizeConfig(mod.userConfig), ctx, { forceCancel: true });
    if (result.outcome === 'cancelled') cancelled++;
    else console.log(`heist: cancel of ${heist.id} -> ${JSON.stringify(result)}`);
  }
  await pog.pm(
    cancelled ? `Called off ${cancelled} heist${cancelled === 1 ? '' : 's'}. Every stake is refunded.` : 'The heist was already running. It finishes on its own.',
  );
}

await main();
