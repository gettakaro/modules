import { data } from '@takaro/helpers';
import { loadContext, pmPlayer, incomingProposals, deleteProposal, pickProposal } from './marriage-helpers.js';

async function main() {
  const { pog, player, arguments: args } = data;
  const { prefix } = await loadContext();

  const proposal = pickProposal(await incomingProposals(pog.playerId), args.player, prefix, 'denymarry');
  await deleteProposal(proposal);
  await data.player.pm(`You said no to ${proposal.proposerName}.`);
  await pmPlayer(proposal.proposerId, `${player.name} said no to your proposal.`);
}

await main();
