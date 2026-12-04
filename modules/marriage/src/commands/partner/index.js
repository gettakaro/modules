import { data } from '@takaro/helpers';
import {
  loadContext,
  formatDate,
  freshPog,
  playerName,
  getMarriage,
  incomingProposals,
  daysMarried,
  nextAnniversaryDay,
} from './marriage-helpers.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

async function main() {
  const { pog } = data;
  const { prefix } = await loadContext();

  const marriage = await getMarriage(pog.playerId);
  if (!marriage) {
    const proposals = await incomingProposals(pog.playerId);
    if (proposals.length) {
      const names = proposals.map((p) => p.proposerName).join(', ');
      await data.player.pm(`You are not married. Open proposals from: ${names}. Type ${prefix}acceptmarry <name> or ${prefix}denymarry <name>.`);
      return;
    }
    await data.player.pm(`You are not married. Propose with ${prefix}marry <player>.`);
    return;
  }

  const [name, partnerPog] = await Promise.all([
    playerName(marriage.partnerId, marriage.partnerName),
    freshPog(marriage.partnerId).catch(() => null),
  ]);
  const days = Math.max(0, daysMarried(marriage.since));
  await data.player.pm(`You are married to ${name} since ${formatDate(marriage.since)} (${plural(days, 'day')}).`);
  const status = partnerPog?.online ? `${name} is online.` : `${name} is offline.`;
  const next = nextAnniversaryDay(days);
  const nextDate = next ? new Date(new Date(marriage.since).getTime() + next * 86400000).toISOString() : null;
  const nextNote = next ? ` Next anniversary: day ${next}, on ${formatDate(nextDate)}.` : '';
  await data.player.pm(`${status}${nextNote}`);
}

await main();
