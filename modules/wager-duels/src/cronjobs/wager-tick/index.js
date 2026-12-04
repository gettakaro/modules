import { data } from '@takaro/helpers';
import { readConfig, loadContext, listDuels, closePending, dropStuckPending, settleDuel, KILL_GRACE_MS } from './wager-helpers.js';

async function main() {
  const duels = await listDuels();
  if (duels.length === 0) return;
  const cfg = readConfig(data.module);
  const ctx = await loadContext(false);
  const now = Date.now();

  for (const duel of duels) {
    try {
      if (duel.status === 'pending') {
        if (now <= new Date(duel.acceptBy).getTime()) continue;
        const closed = await closePending(duel, {
          challenger: `${duel.targetName} did not accept your wager duel in time. No money was taken.`,
          target: `The wager duel challenge from ${duel.challengerName} expired.`,
        });
        if (!closed) await dropStuckPending(duel, now);
      } else if (duel.status === 'active' && now > new Date(duel.fightEndsAt).getTime() + KILL_GRACE_MS) {
        await settleDuel(duel, { refund: `Time is up: no kill in the wager duel between ${duel.challengerName} and ${duel.targetName}.` }, ctx, cfg);
      }
    } catch (err) {
      console.error(`wager-duels: tick failed for duel ${duel.id}: ${err?.message ?? err}`);
    }
  }
}

await main();
