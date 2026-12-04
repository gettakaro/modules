import { data, TakaroUserError } from '@takaro/helpers';
import {
  USE_PERMISSION,
  requirePermission,
  loadContext,
  money,
  safeAmount,
  formatDuration,
  freshPog,
  playerName,
  pmTo,
  getMarriage,
  incomingProposals,
  outgoingProposal,
  createProposal,
} from './marriage-helpers.js';

async function main() {
  const { pog, player, arguments: args } = data;
  const cfg = data.module.userConfig;
  requirePermission(USE_PERMISSION, 'You do not have permission to marry on this server.');
  const { prefix, currencyName, economy } = await loadContext();

  const target = args.target;
  if (!target || !target.playerId) throw new TakaroUserError(`Usage: ${prefix}marry <player>`);
  if (target.playerId === pog.playerId) throw new TakaroUserError('You cannot marry yourself.');

  const targetName = await playerName(target.playerId);
  const targetPog = await freshPog(target.playerId);
  if (!targetPog?.online) throw new TakaroUserError(`${targetName} is not online. You can only propose to players who are online.`);

  const [mine, theirs] = await Promise.all([getMarriage(pog.playerId), getMarriage(target.playerId)]);
  if (mine) throw new TakaroUserError(`You are already married to ${mine.partnerName}.`);
  if (theirs) throw new TakaroUserError(`${targetName} is already married.`);

  const [open, toMe] = await Promise.all([outgoingProposal(pog.playerId), incomingProposals(pog.playerId)]);
  if (toMe.some((p) => p.proposerId === target.playerId)) {
    throw new TakaroUserError(`${targetName} already proposed to you. Type ${prefix}acceptmarry ${targetName} to say yes.`);
  }
  if (open) {
    throw new TakaroUserError(`You already proposed to ${open.targetName}. Wait for an answer or until it expires.`);
  }

  const fee = economy ? safeAmount(cfg.weddingFee) : 0;
  if (fee > 0) {
    const balance = (await freshPog(pog.playerId)).currency ?? 0;
    if (balance < fee) {
      throw new TakaroUserError(`A wedding costs ${money(fee, currencyName)} and you have ${money(balance, currencyName)}.`);
    }
  }

  const timeoutMs = cfg.proposalTimeoutMinutes * 60000;
  const now = new Date();
  const stored = await createProposal({
    proposerId: pog.playerId,
    proposerName: player.name,
    targetId: target.playerId,
    targetName,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + timeoutMs).toISOString(),
  });
  if (!stored) throw new TakaroUserError(`You already proposed to ${targetName}.`);

  const expires = formatDuration(timeoutMs);
  await pmTo(targetPog.gameId, `${player.name} asks you to marry them!`);
  await pmTo(targetPog.gameId, `Type ${prefix}acceptmarry ${player.name} to say yes or ${prefix}denymarry ${player.name} to say no (expires in ${expires}).`);
  const feeNote = fee > 0 ? ` If they say yes, you pay the wedding fee of ${money(fee, currencyName)}.` : '';
  await data.player.pm(`You proposed to ${targetName}. The proposal expires in ${expires}.${feeNote}`);
}

await main();
