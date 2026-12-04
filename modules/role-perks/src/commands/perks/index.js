import { data } from '@takaro/helpers';
import {
  describeKit,
  fill,
  formatDuration,
  getContext,
  hasKit,
  kitReadyAt,
  periodLabel,
  playerTier,
} from './perks-helpers.js';

async function main() {
  const { gameServerId, pog, module: mod } = data;
  const config = mod.userConfig;
  const ctx = await getContext(gameServerId);
  const tier = playerTier(config, pog);

  if (!tier) {
    const text = fill(config.noPerksMessage ?? 'You have no supporter perks on this server.', { prefix: ctx.prefix });
    await pog.pm(text || 'You have no supporter perks on this server.');
    return;
  }

  await pog.pm(`Your perks: ${tier.name} (tier ${tier.tier}).`);
  if (hasKit(tier, ctx.economyOn)) {
    await pog.pm(`Kit ${periodLabel(tier.kitPeriodDays)}: ${await describeKit(tier, ctx)}.`);
    const nowMs = Date.now();
    const readyAt = await kitReadyAt(tier, gameServerId, mod.moduleId, pog.playerId, nowMs);
    if (readyAt) {
      await pog.pm(`Next kit in ${formatDuration(readyAt - nowMs)}.`);
    } else {
      await pog.pm(`Your kit is ready: type ${ctx.prefix}perkkit to claim it.`);
    }
  }
  const extra = fill(tier.perksText, { prefix: ctx.prefix, tierName: tier.name });
  if (extra) await pog.pm(`Also: ${extra}`);
}

await main();
