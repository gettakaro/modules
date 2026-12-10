import { data, takaro, TakaroUserError, checkPermission } from '@takaro/helpers';
import { addToFund, completeRounds, goalOf, getFundTotal, surelyNotApplied } from './fund-helpers.js';

async function main() {
  const { pog, player, gameServerId, arguments: args, module: mod } = data;

  if (!checkPermission(pog, 'COMMUNITY_FUND_CONTRIBUTE')) {
    throw new TakaroUserError('You do not have permission to contribute to the community fund.');
  }

  const amount = args.amount;
  const config = mod.userConfig;
  const moduleId = mod.moduleId;

  if (amount === undefined || amount === null) {
    throw new TakaroUserError('Usage: fund <amount> — Amount must be a positive whole number.');
  }

  if (!Number.isInteger(amount) || amount < 1) {
    throw new TakaroUserError('Usage: fund <amount> — Amount must be a positive whole number.');
  }

  if (amount < config.minimumContribution) {
    throw new TakaroUserError(
      `Minimum contribution is ${config.minimumContribution}. You tried to contribute ${amount}.`,
    );
  }

  const threshold = goalOf(config);
  if (!threshold) {
    throw new TakaroUserError('The community fund is not currently configured. Please contact an admin.');
  }

  // pog.currency is the balance at dispatch time; the deduct API also refuses an amount the player lacks.
  if (pog.currency < amount) {
    throw new TakaroUserError(
      `You don't have enough currency. You have ${pog.currency} but tried to contribute ${amount}.`,
    );
  }

  // Take the money first, then add it to the pot with an atomic increment. The pot is never read and
  // rewritten here, so a parallel /fund or an outside payment into the pot (wealth-tax) is never lost.
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerDeductCurrency(gameServerId, pog.playerId, {
      currency: amount,
    });
  } catch (err) {
    if (surelyNotApplied(err)) {
      console.error(`Fund: currency deduction refused for player ${player.name} (amount=${amount}). Error: ${err}`);
      throw new TakaroUserError(`Could not take ${amount} from your balance. Nothing was contributed.`);
    }
    console.error(`Fund: UNCLEAR whether ${amount} was taken from ${player.name}; not added to the pot. Error: ${err}`);
    throw new TakaroUserError(`Your ${amount} may have been taken, but it did not reach the fund. Please ask an admin to check.`);
  }

  let newTotal;
  try {
    newTotal = await addToFund(gameServerId, moduleId, amount);
  } catch (err) {
    if (!surelyNotApplied(err)) {
      // Unclear (timeout, 5xx): the money may be in the pot already. A refund could create money.
      console.error(`Fund: UNCLEAR whether ${amount} from ${player.name} reached the pot; not refunded. Error: ${err}`);
      throw new TakaroUserError(`Your ${amount} was taken, but the fund did not confirm it. Please ask an admin to check.`);
    }
    console.error(`Fund: the pot refused ${amount} from ${player.name}, refunding. Error: ${err}`);
    try {
      await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(gameServerId, pog.playerId, {
        currency: amount,
      });
    } catch (refundErr) {
      console.error(`Fund: REFUND FAILED for ${player.name} (amount=${amount}). Error: ${refundErr}`);
      throw new TakaroUserError(`The fund could not take your ${amount} and the refund failed. Please contact an admin.`);
    }
    throw new TakaroUserError('The community fund could not take your contribution right now. You were refunded.');
  }

  console.log(`Fund contribution: player=${player.name}, amount=${amount}, newTotal=${newTotal}, threshold=${threshold}`);

  // The money is in the pot now: nothing below may make the command look failed (the player would pay again).
  try {
    await reportContribution(pog, player, gameServerId, moduleId, config, amount, newTotal, threshold);
  } catch (err) {
    console.error(`Fund: contribution of ${amount} by ${player.name} is in the pot, but the reply failed. Error: ${err}`);
    try {
      await pog.pm(`You contributed ${amount} to the community fund.`);
    } catch {
      // nothing more to do
    }
  }
}

async function reportContribution(pog, player, gameServerId, moduleId, config, amount, newTotal, threshold) {
  const rounds = newTotal >= threshold ? await completeRounds(gameServerId, moduleId, config, player.name) : [];

  if (rounds.length > 0) {
    const round = rounds[rounds.length - 1];
    await pog.pm(
      `You contributed ${amount} to the community fund. The community fund goal has been met! A new round begins.${round !== null ? ` (Round #${round})` : ''}`,
    );
    return;
  }

  // Another command may just have completed the round: show the pot as it is now.
  const current = newTotal >= threshold ? await getFundTotal(gameServerId, moduleId) : newTotal;
  const shown = Math.max(0, Math.min(current, threshold));
  const percent = Math.floor((shown / threshold) * 100);
  // Below 0 only after a lost put-back: say so instead of silently filling the hole.
  const warn = current < 0 ? ' The fund total needs an admin to check it.' : '';
  await pog.pm(`You contributed ${amount} to the community fund. Current total: ${shown}/${threshold} (${percent}%).${warn}`);

  if (config.broadcastContributions) {
    await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
      message: `${player.name} contributed ${amount} to the community fund! Total: ${shown}/${threshold} (${percent}%)`,
      opts: {},
    });
  }
}

await main();
