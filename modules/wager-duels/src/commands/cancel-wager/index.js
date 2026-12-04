import { data, TakaroUserError } from '@takaro/helpers';
import { requireUse, listDuels, closePending } from './wager-helpers.js';

async function main() {
  const { pog, player } = data;
  requireUse(pog);

  const duel = (await listDuels()).find((d) => d.challengerId === pog.playerId);
  if (!duel) throw new TakaroUserError('You have no open wager challenge.');
  if (duel.status !== 'pending') throw new TakaroUserError('Your duel was already accepted. It cannot be cancelled now.');

  const closed = await closePending(duel, { target: `${player.name} cancelled the wager duel challenge.` });
  if (!closed) throw new TakaroUserError('That challenge was already accepted or closed.');
  await pog.pm(`You cancelled your wager duel challenge to ${duel.targetName}.`);
}

await main();
