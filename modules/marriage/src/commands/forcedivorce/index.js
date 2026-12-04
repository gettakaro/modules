import { data, TakaroUserError } from '@takaro/helpers';
import {
  MANAGE_PERMISSION,
  requirePermission,
  playerName,
  pmPlayer,
  lockPair,
  unlockPair,
  getMarriage,
  endMarriage,
} from './marriage-helpers.js';

async function main() {
  requirePermission(MANAGE_PERMISSION, 'You do not have permission to end marriages.');
  const target = data.arguments.target;
  if (!target?.playerId) throw new TakaroUserError('Name the player whose marriage to end.');
  const targetName = await playerName(target.playerId);

  const first = await getMarriage(target.playerId);
  if (!first) throw new TakaroUserError(`${targetName} is not married.`);

  const gates = await lockPair(target.playerId, first.partnerId);
  if (!gates) throw new TakaroUserError('That marriage is busy right now. Try again in a moment.');
  try {
    const marriage = await getMarriage(target.playerId);
    if (!marriage) throw new TakaroUserError(`${targetName} is not married.`);
    const ended = await endMarriage(marriage, target.playerId);
    if (!ended.removed) throw new TakaroUserError('The marriage could not be removed. Try again.');
    if (!ended.partnerCleared) {
      await data.player.pm(
        `Ended the marriage of ${targetName}, but ${marriage.partnerName}'s side could not be removed. Run forcedivorce ${marriage.partnerName} too.`,
      );
    } else {
      await data.player.pm(`Ended the marriage of ${targetName} and ${marriage.partnerName}.`);
    }
    const note = 'Staff ended your marriage. You are no longer married.';
    if (target.playerId !== data.pog.playerId) await pmPlayer(target.playerId, note);
    if (marriage.partnerId !== data.pog.playerId) await pmPlayer(marriage.partnerId, note);
  } finally {
    await unlockPair(gates);
  }
}

await main();
