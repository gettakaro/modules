import { data, TakaroUserError } from '@takaro/helpers';
import {
  loadContext,
  money,
  safeAmount,
  freshPog,
  pmPlayer,
  broadcast,
  charge,
  pay,
  lockPair,
  unlockPair,
  getMarriage,
  getCouple,
  endMarriage,
} from './marriage-helpers.js';

async function main() {
  const { pog, player } = data;
  const cfg = data.module.userConfig;
  const { prefix, currencyName, economy } = await loadContext();

  const first = await getMarriage(pog.playerId);
  if (!first) throw new TakaroUserError('You are not married.');

  const fullFee = economy ? safeAmount(cfg.divorceFee) : 0;
  // A one-sided row (the partner's side is already gone) is cleaned up for free.
  const firstFee = (await getCouple(pog.playerId)) ? fullFee : 0;
  if (firstFee > 0) {
    const balance = (await freshPog(pog.playerId)).currency ?? 0;
    if (balance < firstFee) {
      throw new TakaroUserError(`A divorce costs ${money(firstFee, currencyName)} and you have ${money(balance, currencyName)}.`);
    }
  }

  const gates = await lockPair(pog.playerId, first.partnerId);
  if (!gates) throw new TakaroUserError('Your marriage is busy right now. Try again in a moment.');
  let name;
  try {
    // Read again under the lock: a parallel divorce may have ended it already.
    const marriage = await getMarriage(pog.playerId);
    if (!marriage) throw new TakaroUserError('You are not married.');
    name = marriage.partnerName;
    const fee = (await getCouple(pog.playerId)) ? fullFee : 0;

    if (!(await charge(pog.playerId, fee))) {
      throw new TakaroUserError(`A divorce costs ${money(fee, currencyName)} and you cannot pay it.`);
    }
    let ended = { removed: false, partnerCleared: false };
    try {
      ended = await endMarriage(marriage, pog.playerId);
    } catch (err) {
      console.log(`marriage: divorce failed: ${err?.message ?? err}`);
    }
    if (!ended.removed) {
      const refunded = await pay(pog.playerId, fee, 'divorce fee refund');
      throw new TakaroUserError(
        refunded ? 'The divorce could not be saved. You were not charged.' : 'The divorce could not be saved and refunding the fee failed. Please tell an admin.',
      );
    }
    if (!ended.partnerCleared) console.error(`marriage: divorce of ${pog.playerId} left ${marriage.partnerId} one-sided, run forcedivorce on them`);
    const feeNote = fee > 0 ? ` You paid ${money(fee, currencyName)}.` : '';
    await data.player.pm(`You are divorced from ${name}.${feeNote}`);
    await pmPlayer(marriage.partnerId, `${player.name} divorced you. You are no longer married. Propose again with ${prefix}marry <player>.`);
  } finally {
    await unlockPair(gates);
  }
  if (cfg.announceDivorces) await broadcast(`${player.name} and ${name} are divorced.`);
}

await main();
