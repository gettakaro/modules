import { data } from '@takaro/helpers';
import { createContext, addStat, statInUse, isTransfer } from './ach-helpers.js';

async function main() {
  const { player, eventData } = data;
  if (!player || !eventData) return;
  const amount = Math.floor(Number(eventData.amount));
  if (!(amount > 0)) return;
  const ctx = createContext(data);
  if (!statInUse(ctx.cfg, 'currencyEarned')) return;
  // currencyEarned is net: money a counted source takes back (bank deposit, game stake) is subtracted,
  // so moving money in and out of a module never unlocks anything.
  const source = String(eventData.source || 'module');
  // Money sent to another player is subtracted too: else a friend could pass money back as a
  // stake they lose on purpose, and it would count as earned twice.
  if (!isTransfer(eventData) && !ctx.cfg.earnedSources.includes(source)) return;
  await addStat(ctx, player.id, 'currencyEarned', -amount, { pog: data.pog });
}

await main();
