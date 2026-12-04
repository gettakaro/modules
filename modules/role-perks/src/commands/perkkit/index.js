import { data, TakaroUserError } from '@takaro/helpers';
import {
  claimKit,
  DAY_MS,
  deliverPendingItems,
  describeItems,
  fill,
  formatDuration,
  getContext,
  giveItems,
  hasKit,
  payCurrency,
  playerTier,
  queueItems,
  releaseClaim,
} from './perks-helpers.js';

const UNSURE_ITEMS = (names) => `Giving ${names} may have failed. Please tell an admin if it is missing.`;

async function main() {
  const { gameServerId, pog, module: mod } = data;
  const config = mod.userConfig;
  const moduleId = mod.moduleId;
  const playerId = pog.playerId;
  const ctx = await getContext(gameServerId);

  // Items kept from an earlier kit come first, even when the player lost the tier: they already earned them.
  const kept = await deliverPendingItems(gameServerId, moduleId, playerId);
  const hadKept = kept.given.length > 0 || kept.unsure.length > 0;
  if (kept.given.length > 0) await pog.pm(`You received your kept kit items: ${await describeItems(kept.given)}.`);
  if (kept.unsure.length > 0) await pog.pm(UNSURE_ITEMS(await describeItems(kept.unsure)));

  // After kept items were handed out, a refusal is a plain PM, not an error.
  const refuse = async (message) => {
    if (hadKept) {
      await pog.pm(message);
      return;
    }
    throw new TakaroUserError(message);
  };

  const tier = playerTier(config, pog);
  if (!tier) {
    const text = fill(config.noPerksMessage ?? '', { prefix: ctx.prefix });
    return refuse(text || 'You have no supporter perks on this server.');
  }
  if (!hasKit(tier, ctx.economyOn)) {
    return refuse(`Your tier ${tier.name} has no kit on this server.`);
  }

  const nowMs = Date.now();
  // Claim first (atomic, unique per player), pay after. Of two commands at once only one gets here.
  const { claimId, readyAtMs } = await claimKit(tier, gameServerId, moduleId, playerId, nowMs);
  if (!claimId) {
    return refuse(
      readyAtMs
        ? `You already claimed your ${tier.name} kit. Next kit in ${formatDuration(readyAtMs - nowMs)}.`
        : 'Your kit is being claimed right now. Please try again in a moment.',
    );
  }

  const givenParts = [];
  const currency = ctx.economyOn ? tier.kitCurrency : 0;
  let currencyUnsure = false;
  if (currency > 0) {
    const paid = await payCurrency(gameServerId, playerId, currency);
    if (paid === false) {
      // Refused, so nothing was paid: undo the claim so the player can try again.
      const released = await releaseClaim(claimId);
      throw new TakaroUserError(
        released
          ? 'Your kit could not be given, nothing was taken. Please try again in a moment.'
          : 'Your kit could not be given. Please tell an admin.',
      );
    }
    // Maybe paid: keep the claim so it can never be paid twice, but still give the items.
    if (paid === true) givenParts.push(`${currency} ${ctx.currency}`);
    else currencyUnsure = true;
  }

  const items = await giveItems(gameServerId, playerId, tier.kitItems);
  const nothingGiven = currency === 0 && items.given.length === 0 && items.unsure.length === 0;
  if (nothingGiven && items.failed.length > 0) {
    // Items only, and every one was refused: undo the claim instead of keeping the player waiting a whole period.
    if (await releaseClaim(claimId)) {
      return refuse('Your kit items could not be given, nothing was taken. Please try again in a moment.');
    }
  }

  if (items.given.length > 0) givenParts.push(await describeItems(items.given));
  await pog.pm(`You claimed your ${tier.name} kit${givenParts.length > 0 ? `: ${givenParts.join(', ')}` : ''}.`);
  if (currencyUnsure) {
    await pog.pm(`Paying ${currency} ${ctx.currency} may have failed. Check your balance and tell an admin if it is missing.`);
  }
  if (items.failed.length > 0) {
    const names = await describeItems(items.failed);
    const queued = await queueItems(gameServerId, moduleId, playerId, items.failed, `${claimId}`);
    await pog.pm(
      queued
        ? `Could not give ${names} right now. Type ${ctx.prefix}perkkit again later to get them.`
        : `Could not give ${names}. Please tell an admin.`,
    );
  }
  if (items.unsure.length > 0) await pog.pm(UNSURE_ITEMS(await describeItems(items.unsure)));
  await pog.pm(`Next kit in ${formatDuration(tier.kitPeriodDays * DAY_MS)}.`);
}

await main();
