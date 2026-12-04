import { data, TakaroUserError } from '@takaro/helpers';
import {
  USE_PERMISSION,
  requirePermission,
  loadContext,
  money,
  safeAmount,
  freshPog,
  pmTo,
  charge,
  pay,
  transfer,
  getMarriage,
  getCouple,
  takeBusy,
  releaseGate,
} from './marriage-helpers.js';

async function main() {
  const { pog, player, arguments: args } = data;
  const cfg = data.module.userConfig;
  requirePermission(USE_PERMISSION, 'You do not have permission to send gifts.');
  const { prefix, currencyName, economy } = await loadContext();
  if (!economy) throw new TakaroUserError('The economy is turned off on this server, so there is nothing to gift.');

  const marriage = await getMarriage(pog.playerId);
  if (!marriage) throw new TakaroUserError(`You are not married. Propose with ${prefix}marry <player>.`);
  if (marriage.partnerId === pog.playerId) throw new TakaroUserError('You cannot send a gift to yourself.');

  const min = Math.max(1, safeAmount(cfg.giftMin));
  const max = safeAmount(cfg.giftMax);
  const raw = Number(args.amount);
  const usage = `Usage: ${prefix}partnergift <amount>, a whole number from ${money(min, currencyName)}${max ? ` to ${money(max, currencyName)}` : ''}.`;
  if (!Number.isSafeInteger(raw) || raw <= 0) throw new TakaroUserError(usage);
  if (raw < min) throw new TakaroUserError(`The smallest gift is ${money(min, currencyName)}.`);
  if (max && raw > max) throw new TakaroUserError(`The largest gift is ${money(max, currencyName)}.`);
  const amount = raw;

  const pct = Math.min(100, Math.max(0, Number(cfg.giftFeePercent) || 0));
  // Rounded to 1e-6 first so float noise (3000 x 1.1% = 33.00000000000001) does not add a coin.
  const fee = pct > 0 ? Math.ceil(Math.round(amount * pct * 10000) / 1000000) : 0;
  if (!Number.isSafeInteger(amount + fee)) throw new TakaroUserError(usage);

  // The sender's busy gate (the one divorce and weddings lock): one gift at a time, and no divorce
  // can end the marriage while the gift is on its way.
  const gate = await takeBusy(pog.playerId);
  if (!gate) throw new TakaroUserError('Your last gift or a divorce is still being handled. Try again in a moment.');
  let partner;
  const feeNote = fee > 0 ? ` plus a fee of ${money(fee, currencyName)}` : '';
  try {
    const couple = await getCouple(pog.playerId);
    if (!couple || couple.partnerId !== marriage.partnerId) throw new TakaroUserError(`You are no longer married to ${marriage.partnerName}.`);
    const [me, partnerPog] = await Promise.all([freshPog(pog.playerId), freshPog(marriage.partnerId)]);
    partner = partnerPog;
    if (!partner?.id) throw new TakaroUserError(`${marriage.partnerName} cannot be found on this server.`);
    const balance = me.currency ?? 0;
    if (balance < amount + fee) {
      throw new TakaroUserError(`That gift costs ${money(amount, currencyName)}${feeNote}, and you have ${money(balance, currencyName)}.`);
    }

    // Fee first, then one transfer call (both sides or neither). A failed transfer gives the fee back.
    if (!(await charge(pog.playerId, fee))) throw new TakaroUserError('You cannot pay the gift fee right now.');
    if (!(await transfer(me.id, partner.id, amount))) {
      const refunded = await pay(pog.playerId, fee, 'gift fee refund');
      throw new TakaroUserError(
        refunded ? 'The gift could not be sent. You were not charged.' : 'The gift could not be sent and refunding the fee failed. Please tell an admin.',
      );
    }
  } finally {
    await releaseGate(gate);
  }

  await data.player.pm(`You sent ${money(amount, currencyName)} to ${marriage.partnerName}${feeNote}.`);
  if (partner.online) await pmTo(partner.gameId, `${player.name} sent you a gift of ${money(amount, currencyName)}.`);
}

await main();
