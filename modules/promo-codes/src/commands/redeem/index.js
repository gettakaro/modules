import { data, checkPermission, TakaroUserError } from '@takaro/helpers';
import {
  REDEEM_PERMISSION,
  claimForPlayer,
  countWrong,
  describeReward,
  findCode,
  giveItems,
  giveUseBack,
  isExpired,
  maxUsesOf,
  normalizeCode,
  noteOnClaim,
  payCurrency,
  queueItems,
  releaseClaim,
  safeReward,
  takeUse,
  textContext,
  validCode,
  wordsAfterTrigger,
  wrongCount,
} from './promo-helpers.js';

async function main() {
  const { gameServerId, player, pog, module: mod, arguments: args, chatMessage } = data;
  const config = mod.userConfig;
  const moduleId = mod.moduleId;
  const nowMs = Date.now();
  const { prefix, currency } = await textContext(gameServerId);

  if (!checkPermission(pog, REDEEM_PERMISSION)) {
    throw new TakaroUserError('You are not allowed to redeem promo codes on this server.');
  }

  const code = normalizeCode(wordsAfterTrigger(chatMessage, prefix, [String(args.code ?? '')])[0]);
  if (!code) throw new TakaroUserError(`Usage: ${prefix}redeem <CODE>`);

  const limit = Math.max(1, Math.floor(Number(config.maxWrongCodesPerHour) || 5));
  if ((await wrongCount(gameServerId, moduleId, pog.playerId)) >= limit) {
    throw new TakaroUserError('Too many wrong codes. Please try again in an hour.');
  }

  const def = validCode(code) ? await findCode(gameServerId, mod, code) : null;
  if (!def) {
    await countWrong(gameServerId, moduleId, pog.playerId, nowMs);
    throw new TakaroUserError(`Code ${code} does not exist. Check the spelling.`);
  }
  if (def.disabled) throw new TakaroUserError(`Code ${code} is disabled.`);
  if (isExpired(def, nowMs)) throw new TakaroUserError(`Code ${code} has expired.`);

  const { reward, error } = safeReward(def, config);
  if (!reward) {
    console.error(`promo-codes: code ${code} cannot be paid: ${error}`);
    throw new TakaroUserError(`Code ${code} is not set up correctly. Please tell an admin.`);
  }

  // Gate 1: once per player (unique row). Gate 2: max uses (atomic counter). Only then pay.
  const claimId = await claimForPlayer(gameServerId, moduleId, def, { id: pog.playerId, name: player.name }, nowMs, reward);
  if (!claimId) throw new TakaroUserError(`You already redeemed code ${code}.`);

  let gotUse;
  try {
    gotUse = await takeUse(gameServerId, moduleId, def, maxUsesOf(def));
  } catch (err) {
    await releaseClaim(claimId);
    throw err;
  }
  if (!gotUse) {
    await releaseClaim(claimId);
    throw new TakaroUserError(`Code ${code} is all used up.`);
  }

  let payUnknown = false;
  if (reward.currency > 0) {
    const paid = await payCurrency(gameServerId, pog.playerId, reward.currency);
    if (paid === false) {
      // Nothing was given: undo both gates so the player can try again.
      await giveUseBack(gameServerId, moduleId, def);
      const released = await releaseClaim(claimId);
      throw new TakaroUserError(
        released
          ? `Code ${code} could not be paid out right now. Nothing was used, please try again in a moment.`
          : `Code ${code} could not be paid out. Please tell an admin.`,
      );
    }
    // Unclear: keep the claim (paying again could pay twice), still give the items, and flag it for the admin.
    payUnknown = paid === 'unknown';
  }

  let queued = 0;
  let lost = 0;
  let unclearItems = 0;
  if (reward.items.length > 0) {
    const { failed, unclear } = await giveItems(gameServerId, pog.playerId, reward.items);
    unclearItems = unclear.length;
    if (failed.length > 0) {
      if (await queueItems(gameServerId, moduleId, pog.playerId, failed, `${code}_${nowMs}`)) queued = failed.length;
      else lost = failed.length;
    }
  }
  if (payUnknown || queued > 0 || lost > 0 || unclearItems > 0) {
    await noteOnClaim(claimId, {
      code,
      at: nowMs,
      name: player.name,
      currency: reward.currency,
      items: reward.items,
      ...(payUnknown ? { payUnknown: true } : {}),
      ...(queued + lost > 0 ? { itemsFailed: queued + lost } : {}),
      ...(unclearItems > 0 ? { itemsUnclear: unclearItems } : {}),
    });
  }

  if (payUnknown) {
    await pog.pm(`Code ${code} had a problem and the ${currency} may not have arrived. Please tell an admin.`);
  } else {
    await pog.pm(`Code ${code} redeemed: ${await describeReward(reward, currency)}.`);
  }
  if (queued > 0) {
    await pog.pm(`${queued} item(s) could not be given right now. You get them when you join next time.`);
  }
  if (lost + unclearItems > 0) {
    await pog.pm(`${lost + unclearItems} item(s) may not have been given. Please tell an admin.`);
  }
  console.log(`promo-codes: ${player.name} (${pog.playerId}) redeemed ${code}: ${reward.currency} currency, ${reward.items.length} item(s)`);
}

await main();
