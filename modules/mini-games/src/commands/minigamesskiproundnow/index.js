import { data, takaro, TakaroUserError, checkPermission } from '@takaro/helpers';
import {
  getActiveRoundRow, deleteRowById, takeRoundSlot, isPartyGame, settlePartyRound,
} from './mini-games-helpers.js';

async function main() {
  const { pog, gameServerId, module: mod } = data;

  if (!checkPermission(pog, 'MINIGAMES_MANAGE')) {
    throw new TakaroUserError('You do not have permission to manage mini-games.');
  }

  const moduleId = mod.moduleId;
  const row = await getActiveRoundRow(gameServerId, moduleId);
  const round = row?.round;

  if (!round) {
    throw new TakaroUserError('There is no active live round to cancel.');
  }

  if (isPartyGame(round.game)) {
    // Points already earned in the round are paid; no end bonus, no potato penalty.
    const ended = await settlePartyRound({ gameServerId, moduleId, config: mod.userConfig, row, reason: 'cancelled' });
    if (!ended) throw new TakaroUserError('The round is changing right now. Try again in a moment.');
    return;
  }

  if (!(await takeRoundSlot(gameServerId, moduleId, round, 1))) {
    throw new TakaroUserError('This round was just won or closed.');
  }
  await deleteRowById(row.id);

  const emojiMap = { trivia: '❓', scramble: '🔤', mathrace: '➗', reactionrace: '⚡' };
  const emoji = emojiMap[round.game] ?? '🎮';

  await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
    message: `${emoji} Round cancelled by admin. The answer was: ${round.answer}.`,
    opts: {},
  });
}

await main();
