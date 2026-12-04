import { data } from '@takaro/helpers';
import { readConfig, loadContext, listDuels, involves, opponentOf, closePending, settleDuel } from './wager-helpers.js';

async function main() {
  const { player, module: mod } = data;
  if (!player) return;
  const duels = (await listDuels()).filter((d) => involves(d, player.id));
  if (duels.length === 0) return;
  const cfg = readConfig(mod);
  const ctx = await loadContext(false);

  for (const duel of duels) {
    const other = opponentOf(duel, player.id);
    if (duel.status === 'pending') {
      const line = `${player.name} left the server. The wager duel challenge is off.`;
      await closePending(duel, duel.challengerId === player.id ? { target: line } : { challenger: line });
    } else if (duel.armed) {
      if (cfg.onDisconnect === 'forfeit') {
        await settleDuel(duel, { winnerId: other.id, forfeit: true }, ctx, cfg);
      } else {
        await settleDuel(duel, { refund: `${player.name} left the server. The wager duel is cancelled.` }, ctx, cfg);
      }
    }
    // An accepted duel that is not armed yet is still being set up by the accept command; the timeout handles it.
  }
}

await main();
