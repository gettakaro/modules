import { data, TakaroUserError } from '@takaro/helpers';
import {
  claimKit,
  describeItems,
  describeKit,
  fill,
  formatDuration,
  getContext,
  giveItems,
  hasKit,
  kitWindow,
  payCurrency,
  playerTier,
  queueItems,
  releaseClaim,
} from './perks-helpers.js';

async function main() {
  const { gameServerId, pog, module: mod } = data;
  const config = mod.userConfig;
  const moduleId = mod.moduleId;
  const playerId = pog.playerId;
  const ctx = await getContext(gameServerId);
  const tier = playerTier(config, pog);

  if (!tier) {
    const text = fill(config.noPerksMessage ?? '', { prefix: ctx.prefix });
    throw new TakaroUserError(text || 'You have no supporter perks on this server.');
  }
  if (!hasKit(tier, ctx.economyOn)) {
    throw new TakaroUserError(`Your tier ${tier.name} has no kit on this server.`);
  }

  const nowMs = Date.now();
  const window = kitWindow(tier, nowMs);
  // Claim first (atomic, unique per player and period), pay after. Of two commands at once only one gets here.
  const claimId = await claimKit(window, gameServerId, moduleId, playerId, nowMs);
  if (!claimId) {
    throw new TakaroUserError(`You already claimed your ${tier.name} kit. Next kit in ${formatDuration(window.endsAtMs - nowMs)}.`);
  }

  const currency = ctx.economyOn ? tier.kitCurrency : 0;
  if (currency > 0) {
    const paid = await payCurrency(gameServerId, playerId, currency);
    if (paid === false) {
      // Nothing was given: undo the claim so the player can try again.
      const released = await releaseClaim(claimId);
      throw new TakaroUserError(
        released
          ? 'Your kit could not be given, nothing was taken. Please try again in a moment.'
          : 'Your kit could not be given. Please tell an admin.',
      );
    }
    if (paid !== true) {
      // Maybe paid: keep the claim so it can never be paid twice.
      throw new TakaroUserError('Something went wrong while giving your kit. Check your balance and tell an admin if it is missing.');
    }
  }

  const failed = tier.kitItems.length > 0 ? await giveItems(gameServerId, playerId, tier.kitItems) : [];
  if (failed.length > 0 && failed.length === tier.kitItems.length && currency === 0) {
    // Items only, and none arrived: undo the claim instead of keeping the player waiting a whole period.
    if (await releaseClaim(claimId)) {
      throw new TakaroUserError('Your kit items could not be given, nothing was taken. Please try again in a moment.');
    }
  }

  await pog.pm(`You claimed your ${tier.name} kit: ${await describeKit(tier, ctx)}.`);
  if (failed.length > 0) {
    const kept = await queueItems(gameServerId, moduleId, playerId, failed, `${claimId}`);
    const names = await describeItems(failed);
    await pog.pm(
      kept
        ? `Could not give ${names} right now. You get them the next time you join.`
        : `Could not give ${names}. Please tell an admin.`,
    );
  }
  await pog.pm(`Next kit in ${formatDuration(window.endsAtMs - nowMs)}.`);
}

await main();
