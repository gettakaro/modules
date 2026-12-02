import { data, TakaroUserError } from '@takaro/helpers';
import {
  cfg,
  getTexts,
  findGameOf,
  takeStake,
  payOrOwe,
  saveGame,
  withGameLock,
  pmGameId,
  announceTurn,
  gameName,
  potText,
  moveHint,
} from './cbg-helpers.js';

async function main() {
  const { player, pog, gameServerId, module: mod } = data;
  const c = cfg(mod.userConfig);
  const { prefix, currency } = await getTexts(gameServerId);

  const found = await findGameOf(gameServerId, mod.moduleId, player.id);
  if (!found || found.game.status !== 'pending' || found.game.opponentId !== player.id) {
    if (found && found.game.status === 'active') throw new TakaroUserError(`You are already in a game. See it with ${prefix}board.`);
    throw new TakaroUserError('You have no open challenge to accept.');
  }
  const bet = Number(found.game.bet) || 0;
  if (bet > 0 && (Number(pog.currency) || 0) < bet) {
    throw new TakaroUserError(`You need ${bet} ${currency} to accept. Type ${prefix}decline to refuse.`);
  }

  // Under the game lock: the expiry cron or a withdraw cannot end the game between our read and our write.
  const game = await withGameLock(gameServerId, mod.moduleId, found.game.challengerId, async (fresh) => {
    if (!fresh || fresh.game.id !== found.game.id || fresh.game.status !== 'pending') {
      throw new TakaroUserError('That challenge is gone (it expired or was withdrawn).');
    }
    const { variable, game: g } = fresh;
    if (!(await takeStake(gameServerId, player.id, bet))) {
      throw new TakaroUserError(`You need ${bet} ${currency} to accept. Type ${prefix}decline to refuse.`);
    }
    // Random first player; the starter plays X.
    const challengerStarts = Math.random() < 0.5;
    g.status = 'active';
    g.challengerMark = challengerStarts ? 'X' : 'O';
    g.turn = 'X';
    g.round = 1;
    g.score = { X: 0, O: 0 };
    g.acceptedAt = new Date().toISOString();
    g.lastMoveAt = g.acceptedAt;
    if (!(await saveGame(variable, g))) {
      await payOrOwe(gameServerId, mod.moduleId, player.id, bet);
      throw new TakaroUserError('That challenge just expired. Your stake was refunded.');
    }
    return g;
  });
  const challengerStarts = game.challengerMark === 'X';

  const xName = challengerStarts ? game.challengerName : game.opponentName;
  const oName = challengerStarts ? game.opponentName : game.challengerName;
  const name = gameName(game);
  if (game.game === 'rps') {
    const bo = c.rpsBestOf > 1 ? ` Best of ${c.rpsBestOf}.` : '';
    const line = `Game on: ${name}, ${game.challengerName} vs ${game.opponentName}.${potText(game, currency)}${bo}`;
    for (const gid of [game.challengerGameId, game.opponentGameId]) {
      await pmGameId(gameServerId, gid, line);
      await pmGameId(gameServerId, gid, `Pick in secret: ${moveHint(game, prefix)}`);
    }
    return;
  }
  const line = `Game on: ${name}, ${xName} (X) vs ${oName} (O).${potText(game, currency)} X starts.`;
  await pmGameId(gameServerId, game.challengerGameId, line);
  await pmGameId(gameServerId, game.opponentGameId, line);
  await announceTurn(gameServerId, game, prefix);
}

await main();
