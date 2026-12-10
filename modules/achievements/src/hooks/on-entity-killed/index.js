import { data } from '@takaro/helpers';
import { createContext, addStat } from './ach-helpers.js';

async function main() {
  const { player, eventData } = data;
  // The killer comes from the game's own kill event, never from chat text.
  if (!player) return;
  const ctx = createContext(data);
  const entity = String(eventData?.entity ?? '').toLowerCase();
  // Player kills count as PvP (with a repeat cooldown) in the death hook, never here.
  if (entity === 'player' || entity.endsWith(':player')) return;
  const wanted = ctx.cfg.killEntityFilter;
  if (wanted.length && !wanted.some((w) => entity.includes(w))) return;
  await addStat(ctx, player.id, 'kills', 1, { pog: data.pog });
}

await main();
