import { data, TakaroUserError } from '@takaro/helpers';
import { getTexts, findGameOf, claimEnd, finishGame, withGameLock } from './cbg-helpers.js';

async function main() {
  const { player, gameServerId, module: mod } = data;
  const texts = await getTexts(gameServerId);

  const found = await findGameOf(gameServerId, mod.moduleId, player.id);
  if (!found || found.game.status !== 'pending' || found.game.opponentId !== player.id) {
    throw new TakaroUserError('You have no open challenge to decline.');
  }
  const game = await withGameLock(gameServerId, mod.moduleId, found.game.challengerId, async (fresh) => {
    // Re-checked inside the lock: an accept that just landed turns it into a running game.
    if (!fresh || fresh.game.id !== found.game.id || fresh.game.status !== 'pending' || !(await claimEnd(fresh.variable))) {
      throw new TakaroUserError('That challenge is already gone.');
    }
    return fresh.game;
  });
  await finishGame(gameServerId, mod, game, {
    refund: true,
    messages: {
      challenger: `${game.opponentName} declined your challenge.`,
      opponent: `You declined the challenge from ${game.challengerName}.`,
    },
  }, texts);
}

await main();
