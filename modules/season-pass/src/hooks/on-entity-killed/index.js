import { data } from '@takaro/helpers';
import { createContext, loadState, grantXp, mobKillCounts } from './sp-helpers.js';

async function main() {
  const { player, pog, eventData } = data;
  // The killer comes from the game's own kill event, never from chat text.
  if (!player) return;
  const ctx = createContext(data);
  if (!mobKillCounts(ctx, eventData)) return;
  const { state } = await loadState(ctx);
  if (!state.current) return;
  await grantXp(ctx, state.current, player.id, ctx.cfg.mobKillXp, { pog });
}

await main();
