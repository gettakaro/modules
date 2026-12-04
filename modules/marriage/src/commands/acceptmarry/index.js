import { data, TakaroUserError } from '@takaro/helpers';
import {
  USE_PERMISSION,
  requirePermission,
  loadContext,
  money,
  safeAmount,
  fill,
  pmPlayer,
  broadcast,
  charge,
  pay,
  lockPair,
  unlockPair,
  getMarriage,
  createMarriage,
  incomingProposals,
  deleteProposal,
  pickProposal,
  clearProposals,
} from './marriage-helpers.js';

async function main() {
  const { pog, player, arguments: args } = data;
  const cfg = data.module.userConfig;
  requirePermission(USE_PERMISSION, 'You do not have permission to marry on this server.');
  const { prefix, currencyName, economy } = await loadContext();

  const proposal = pickProposal(await incomingProposals(pog.playerId), args.player, prefix, 'acceptmarry');
  const proposerName = proposal.proposerName;

  // Both players busy, or neither: two proposals accepted at once cannot both marry the same player.
  const gates = await lockPair(pog.playerId, proposal.proposerId);
  if (!gates) throw new TakaroUserError('One of you is busy with another wedding or divorce. Try again in a moment.');
  try {
    const [mine, theirs] = await Promise.all([getMarriage(pog.playerId), getMarriage(proposal.proposerId)]);
    if (mine) {
      await deleteProposal(proposal);
      throw new TakaroUserError(`You are already married to ${mine.partnerName}.`);
    }
    if (theirs) {
      await deleteProposal(proposal);
      throw new TakaroUserError(`${proposerName} is already married.`);
    }

    // Use the proposal up first: a second accept of the same proposal finds nothing.
    if (!(await deleteProposal(proposal))) throw new TakaroUserError(`The proposal from ${proposerName} is no longer open.`);

    const fee = economy ? safeAmount(cfg.weddingFee) : 0;
    if (!(await charge(proposal.proposerId, fee))) {
      await pmPlayer(proposal.proposerId, `${player.name} said yes, but you cannot pay the wedding fee of ${money(fee, currencyName)}.`);
      throw new TakaroUserError(`${proposerName} cannot pay the wedding fee of ${money(fee, currencyName)}. Ask them to propose again.`);
    }

    try {
      await createMarriage(
        { playerId: proposal.proposerId, name: proposerName },
        { playerId: pog.playerId, name: player.name },
        new Date().toISOString(),
      );
    } catch (err) {
      console.log(`marriage: wedding failed: ${err?.message ?? err}`);
      const refunded = await pay(proposal.proposerId, fee, 'wedding fee refund');
      throw new TakaroUserError(
        refunded
          ? 'The wedding could not be saved. Nobody was charged.'
          : 'The wedding could not be saved and refunding the wedding fee failed. Please tell an admin.',
      );
    }

    // Other open proposals to or from either of them are void now (one partner at a time).
    await clearProposals([pog.playerId, proposal.proposerId]);
    const feeNote = fee > 0 ? ` You paid the wedding fee of ${money(fee, currencyName)}.` : '';
    await data.player.pm(`You are now married to ${proposerName}! Type ${prefix}partner to see your marriage.`);
    await pmPlayer(proposal.proposerId, `${player.name} said yes! You are now married.${feeNote}`);
    if (cfg.announceWeddings) {
      await broadcast(fill(cfg.weddingMessage, { player1: proposerName, player2: player.name }));
    }
  } finally {
    await unlockPair(gates);
  }
}

await main();
