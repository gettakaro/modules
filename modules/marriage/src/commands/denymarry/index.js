import { data, TakaroUserError } from '@takaro/helpers';
import { loadContext, pmPlayer, incomingProposals, deleteProposal, pickProposal } from './marriage-helpers.js';

async function main() {
  const { pog, player, arguments: args } = data;
  const { prefix } = await loadContext();

  const proposal = pickProposal(await incomingProposals(pog.playerId), args.player, prefix, 'denymarry');
  if (!(await deleteProposal(proposal))) throw new TakaroUserError(`The proposal from ${proposal.proposerName} is no longer open.`);
  await data.player.pm(`You said no to ${proposal.proposerName}.`);
  await pmPlayer(proposal.proposerId, `${player.name} said no to your proposal.`);
}

await main();
