import { data } from '@takaro/helpers';
import { createContext, countVote } from './ach-helpers.js';

async function main() {
  const { player, eventData } = data;
  // Only a verified vote names its player; unverified votes never count.
  if (!player || !eventData || eventData.verified !== true || !eventData.voteId) return;
  const ctx = createContext(data);
  if (!(await countVote(ctx, player.id, String(eventData.voteId), data.pog))) {
    console.log(`achievements: vote ${eventData.voteId} already counted`);
  }
}

await main();
