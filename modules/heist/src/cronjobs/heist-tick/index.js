import { data } from '@takaro/helpers';
import { allHeists, resolveHeist, getSetting, normalizeConfig } from './heist-helpers.js';

async function main() {
  const cfg = normalizeConfig(data.module.userConfig);
  const now = Date.now();
  const due = (await allHeists()).filter((h) => new Date(h.closesAt).getTime() <= now);
  if (!due.length) return;
  // Refunds and payouts must still happen when the economy was turned off meanwhile, so no economy check here.
  const ctx = { currencyName: await getSetting('currencyName', 'coins') };
  for (const heist of due) {
    const result = await resolveHeist(heist, cfg, ctx);
    console.log(`heist: ${heist.id} -> ${JSON.stringify(result)}`);
  }
}

await main();
