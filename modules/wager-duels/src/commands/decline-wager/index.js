import { data, TakaroUserError } from '@takaro/helpers';
import { requireUse, listDuels, closePending } from './wager-helpers.js';

async function main() {
  const { pog, player } = data;
  requireUse(pog);

  const duel = (await listDuels()).find((d) => d.status === 'pending' && d.targetId === pog.playerId);
  if (!duel) throw new TakaroUserError('Nobody has challenged you to a wager duel right now.');

  const closed = await closePending(duel, { challenger: `${player.name} declined your wager duel. No money was taken.` });
  if (!closed) throw new TakaroUserError('That challenge was already accepted or closed.');
  await pog.pm(`You declined the wager duel from ${duel.challengerName}.`);
}

await main();
