import { data } from '@takaro/helpers';
import { createContext, addStat, REWARD_REASON, statInUse, isTransfer } from './ach-helpers.js';

async function main() {
  const { player, eventData } = data;
  if (!player || !eventData) return;
  const amount = Math.floor(Number(eventData.amount));
  if (!(amount > 0)) return;
  // This module's own rewards never count as earned (else rewards would unlock more rewards).
  if (String(eventData.reason ?? '').startsWith(REWARD_REASON)) return;
  const ctx = createContext(data);
  // Opt-in stat: nothing is stored until an achievement uses it.
  if (!statInUse(ctx.cfg, 'currencyEarned')) return;
  if (isTransfer(eventData)) return;
  // Takaro records a change without a source as "module".
  const source = String(eventData.source || 'module');
  if (!ctx.cfg.earnedSources.includes(source)) return;
  await addStat(ctx, player.id, 'currencyEarned', amount, { pog: data.pog });
}

await main();
