import { data, takaro, TakaroUserError, checkPermission } from '@takaro/helpers';
import {
  getActiveRoundRow, deleteRowById, checkBanAndCap, awardPoints, normaliseAnswer, recordPlay, takeRoundSlot,
} from './mini-games-helpers.js';

async function main() {
  const { pog, player, gameServerId, arguments: args, module: mod } = data;

  if (!checkPermission(pog, 'MINIGAMES_PLAY')) {
    throw new TakaroUserError('You do not have permission to use mini-games.');
  }

  const moduleId = mod.moduleId;
  const config = mod.userConfig;

  const row = await getActiveRoundRow(gameServerId, moduleId);
  const round = row?.round;
  if (!round) {
    throw new TakaroUserError('There is no active live round right now. Wait for the next one!');
  }

  // Check if expired
  if (round.expiresAt && new Date(round.expiresAt) < new Date()) {
    throw new TakaroUserError('That round has already expired!');
  }

  const response = args.response ? String(args.response).trim() : '';
  if (!response) {
    throw new TakaroUserError('Please provide an answer. Usage: /answer <your answer>');
  }

  // Check ban/cap BEFORE doing any game logic — banned players must not be able to grief
  await checkBanAndCap(gameServerId, moduleId, pog.playerId, config);

  const game = round.game;
  let correct = false;

  if (game === 'trivia' || game === 'scramble') {
    correct = normaliseAnswer(response) === normaliseAnswer(round.answer);
  } else if (game === 'mathrace') {
    const guessNum = parseInt(response, 10);
    correct = !isNaN(guessNum) && guessNum === round.answer;
  } else if (game === 'wordchain' || game === 'counting') {
    throw new TakaroUserError('This is a party round! Just type your word or number in chat, no command needed.');
  } else if (game === 'hotpotato') {
    throw new TakaroUserError('This is a hot potato round! The holder passes it with the potato command.');
  } else if (game === 'reactionrace') {
    // reaction race uses the chat hook, not /answer
    throw new TakaroUserError('This is a Reaction Race! Type the token in chat, not as a command.');
  } else {
    // Unknown game type — do nothing
    await pog.pm('No active round you can answer via /answer right now.');
    return;
  }

  if (!correct) {
    // Silent drop — don't spam chat with "wrong answer"
    return;
  }

  // Atomic win gate: two correct answers at the same moment (or this answer racing the close cron)
  // can never both win, so the round pays exactly once.
  if (!(await takeRoundSlot(gameServerId, moduleId, round, 1))) {
    throw new TakaroUserError('Too late, this round was just won or closed.');
  }

  // We won the gate: end exactly this round (by row id, never a newer one), then pay.
  await deleteRowById(row.id);

  const pointsMap = {
    trivia: config.pointsTriviaWin,
    scramble: config.pointsScrambleWin,
    mathrace: config.pointsMathRaceWin,
  };
  const basePoints = pointsMap[game] ?? 40;

  let award;
  try {
    await recordPlay(gameServerId, moduleId, pog.playerId, game);
    award = await awardPoints({ gameServerId, moduleId, pog, game, points: basePoints, config, playerName: player.name });
  } catch (err) {
    console.error(`miniGames answer: CHECK BY HAND: ${player.name} (${pog.playerId}) won ${game} but saving ${basePoints} points failed: ${err?.message ?? err}`);
    throw new TakaroUserError('You won, but your points could not be saved. Please tell an admin.');
  }
  const { actualPoints, multiplier, currencyPaid, cappedByDaily, clippedByDaily } = award;

  const boostNote = multiplier > 1 ? ` (boost x${multiplier.toFixed(2)})` : '';
  const currencyNote = currencyPaid > 0 ? ` +${currencyPaid} currency` : '';
  const capNote = cappedByDaily
    ? ' Daily point cap reached - no points awarded.'
    : clippedByDaily
      ? ` Daily cap clipped reward to ${actualPoints} points.`
      : '';

  const label = { trivia: 'TRIVIA:', scramble: 'SCRAMBLE:', mathrace: 'MATH:', reactionrace: 'REACTION:' }[game] ?? 'LIVE ROUND:';

  const winMsg = game === 'mathrace'
    ? `${label} CORRECT! @${player.name} = ${round.answer}. +${actualPoints} points${boostNote}${currencyNote}.${capNote}`
    : game === 'scramble'
      ? `${label} CORRECT! @${player.name} unscrambled ${round.answer.toUpperCase()}. +${actualPoints} points${boostNote}${currencyNote}.${capNote}`
      : `${label} CORRECT! @${player.name} wins. Answer: ${round.answer}. +${actualPoints} points${boostNote}${currencyNote}.${capNote}`;

  await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
    message: winMsg,
    opts: {},
  });
}

await main();
