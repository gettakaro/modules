import { data, TakaroUserError, checkPermission } from '@takaro/helpers';
import { readConfig, textContext, loadState, saveState, withLock, deduct, refundNow, broadcast, money, pot, minutesLeft, PLAY_PERMISSION } from './royale-helpers.js';

async function main() {
  const { player, pog, module: mod } = data;
  const moduleId = mod.moduleId;
  const cfg = readConfig(mod.userConfig);
  const ctx = await textContext();
  if (!checkPermission(pog, PLAY_PERMISSION)) throw new TakaroUserError('You do not have permission to play Text Royale.');

  const { state: peek } = await loadState(moduleId);
  if (peek?.status !== 'lobby') {
    throw new TakaroUserError(`There is no Text Royale lobby open. Start one with ${ctx.prefix}royale.`);
  }

  // Everything below runs under the round lock: no double join, and the lobby cannot close half-way.
  const state = await withLock(moduleId, async ({ row, state }) => {
    if (state?.status !== 'lobby') throw new TakaroUserError('The Text Royale lobby just closed.');
    if (state.players.some((p) => p.playerId === player.id)) throw new TakaroUserError('You already joined this Text Royale.');
    if (state.bets.some((b) => b.playerId === player.id)) throw new TakaroUserError('You bet on this round, so you cannot fight in it.');
    if (cfg.maxPlayers > 0 && state.players.length >= cfg.maxPlayers) throw new TakaroUserError(`This Text Royale is full (${cfg.maxPlayers} players).`);
    if (state.fee > 0) {
      if (!ctx.economyEnabled) throw new TakaroUserError('The economy is off on this server, so you cannot pay the entry fee.');
      try {
        await deduct(player.id, state.fee);
      } catch {
        throw new TakaroUserError(`You need ${money(state.fee, ctx)} to join.`);
      }
    }
    const next = { ...state, players: [...state.players, { playerId: player.id, name: player.name, gameId: pog.gameId }] };
    try {
      await saveState(moduleId, row, next);
    } catch (err) {
      console.log(`text-royale: could not save join of ${player.name}: ${err}`);
      if (state.fee > 0) await refundNow(player.id, state.fee);
      throw new TakaroUserError('Joining failed, your entry fee was refunded. Try again.');
    }
    return next;
  });

  await player.pm(`You joined Text Royale!${state.fee > 0 ? ` ${money(state.fee, ctx)} paid.` : ''} It starts in ${minutesLeft(state, Date.now())} min.`);
  await broadcast(`${player.name} joined Text Royale (${state.players.length} fighters${state.fee > 0 ? `, pot ${money(pot(state), ctx)}` : ''}). Join with ${ctx.prefix}royalejoin.`);
}

await main();
