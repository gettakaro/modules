import { data, takaro, checkPermission } from '@takaro/helpers';
import {
  getActiveRoundRow, deleteRowById, awardPoints, recordPlay, findPogByPlayerId, checkBanAndCap, takeRoundSlot, handlePartyChat,
} from './mini-games-helpers.js';

async function main() {
  const { gameServerId, eventData, player, module: mod } = data;

  if (!player || !player.id) {
    console.log('miniGames onChatMessage: no player in event, ignoring');
    return;
  }

  const moduleId = mod.moduleId;
  const config = mod.userConfig;

  const row = await getActiveRoundRow(gameServerId, moduleId);
  const round = row?.round;
  if (!round) return;

  if (round.game === 'wordchain' || round.game === 'counting') {
    await handlePartyChat({ gameServerId, moduleId, config, player, msg: eventData?.msg, row });
    return;
  }
  if (round.game !== 'reactionrace') return;

  // Check if expired
  if (round.expiresAt && new Date(round.expiresAt) < new Date()) return;

  const msg = (eventData?.msg ?? '').trim().toLowerCase();
  const token = round.answer.toLowerCase();

  if (msg !== token) return;

  // Potential winner — validate eligibility BEFORE claiming so a banned player
  // cannot grief the round (it stays active for someone else to win).
  const pog = await findPogByPlayerId(gameServerId, player.id);
  if (!pog) {
    console.error(`miniGames onChatMessage: could not find pog for player ${player.id}`);
    return;
  }

  // Check MINIGAMES_PLAY permission
  if (!checkPermission(pog, 'MINIGAMES_PLAY')) {
    console.log(`miniGames onChatMessage: player ${player.id} lacks MINIGAMES_PLAY, ignoring`);
    return;
  }

  // Check ban — if banned, silently ignore so the round stays active for others
  try {
    await checkBanAndCap(gameServerId, moduleId, pog.playerId, config);
  } catch {
    // Banned player; silently drop — round remains active for others
    console.log(`miniGames onChatMessage: player ${player.id} is banned, ignoring`);
    return;
  }

  // Atomic win gate: of several players typing the token at once, exactly one wins and is paid.
  if (!(await takeRoundSlot(gameServerId, moduleId, round, 1))) return;

  // End exactly this round (by row id, never a newer one), then pay.
  await deleteRowById(row.id);

  let award;
  try {
    await recordPlay(gameServerId, moduleId, pog.playerId, 'reactionrace');
    award = await awardPoints({
      gameServerId, moduleId, pog, game: 'reactionrace', points: config.pointsReactionRaceWin ?? 20, config,
      playerName: player.name,
    });
  } catch (err) {
    console.error(`miniGames onChatMessage: CHECK BY HAND: ${player.name} (${pog.playerId}) won reactionrace but saving points failed: ${err?.message ?? err}`);
    return;
  }
  const { actualPoints, multiplier, currencyPaid, cappedByDaily, clippedByDaily } = award;

  const boostNote = multiplier > 1 ? ` (boost ×${multiplier.toFixed(2)})` : '';
  const currencyNote = currencyPaid > 0 ? ` +${currencyPaid} currency` : '';
  const capNote = cappedByDaily
    ? ' Daily point cap reached — no points awarded.'
    : clippedByDaily
      ? ` Daily cap clipped reward to ${actualPoints} points.`
      : '';

  await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
    message: `⚡ FIRST! @${player.name} snapped ${round.prompt}. +${actualPoints} points${boostNote}${currencyNote}.${capNote}`,
    opts: {},
  });
}

await main();
