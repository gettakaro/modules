import { data, takaro } from '@takaro/helpers';
import {
  getActiveRoundRow, deleteRowById, takeRoundSlot, payOwed, finishLeftoverPayouts, STUCK_ROUND_GRACE_MS, isPartyGame, roundDeadline, settlePartyRound,
} from './mini-games-helpers.js';

async function main() {
  const { gameServerId, module: mod } = data;
  const moduleId = mod.moduleId;
  const config = mod.userConfig;

  try {
    await payOwed(gameServerId, moduleId);
  } catch (err) {
    console.error(`miniGames closeLiveRound: owed payouts not settled: ${err?.message ?? err}`);
  }
  try {
    await finishLeftoverPayouts(gameServerId, moduleId, config);
  } catch (err) {
    console.error(`miniGames closeLiveRound: leftover party payouts not finished: ${err?.message ?? err}`);
  }

  const row = await getActiveRoundRow(gameServerId, moduleId);
  if (!row) return;
  const { round } = row;

  if (isPartyGame(round.game)) {
    if (Date.now() < roundDeadline(round)) return;
    await settlePartyRound({
      gameServerId, moduleId, config, row, reason: round.game === 'hotpotato' ? 'exploded' : 'timeout',
    });
    return;
  }

  if (!round.expiresAt || new Date(round.expiresAt) > new Date()) return;

  // Same win gate as /answer and the reaction hook: a last-second winner and this close never both happen.
  if (!(await takeRoundSlot(gameServerId, moduleId, round, 1))) {
    if (Date.now() > new Date(round.expiresAt).getTime() + STUCK_ROUND_GRACE_MS) {
      console.error(`miniGames closeLiveRound: round ${round.game} stuck after its win was claimed, clearing`);
      await deleteRowById(row.id);
    }
    return;
  }

  // Round expired with no winner
  await deleteRowById(row.id);

  const label = { trivia: 'TRIVIA:', scramble: 'SCRAMBLE:', mathrace: 'MATH:', reactionrace: 'REACTION:' }[round.game] ?? 'LIVE ROUND:';

  const answerDisplay = Array.isArray(round.answer)
    ? round.answer.join(', ')
    : String(round.answer);

  await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
    message: `${label} Time's up! Nobody got it. The answer was: ${answerDisplay}.`,
    opts: {},
  });

  console.log(`miniGames closeLiveRound: closed expired round game=${round.game}, answer=${answerDisplay}`);
}

await main();
