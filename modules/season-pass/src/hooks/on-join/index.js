import { data } from '@takaro/helpers';
import { createContext, loadState, graceSeasons, rulesOf, dailyLogin, playerSnapshot, openRewards, hasPremium, canUse, texts, pmTo } from './sp-helpers.js';

async function main() {
  const { player, pog } = data;
  if (!player || !pog) return;
  const ctx = createContext(data);
  if (!canUse(ctx, pog)) return;
  const { state } = await loadState(ctx);
  if (state.current) {
    try {
      await dailyLogin(ctx, state.current, pog);
    } catch (err) {
      console.error(`season-pass: daily login XP failed for ${player.id}: ${err?.message ?? err}`);
    }
  }
  if (!ctx.cfg.remindOnJoin) return;
  const seasons = [...graceSeasons(ctx, state), state.current].filter(Boolean);
  if (seasons.length === 0) return;
  const snap = await playerSnapshot(ctx, player.id);
  const premium = hasPremium(pog);
  let open = snap.pending.length + snap.owed.length;
  for (const season of seasons) open += openRewards(rulesOf(ctx, season), season, snap, premium).open;
  if (open > 0) {
    const t = await texts(ctx);
    await pmTo(ctx, pog.gameId, `You have ${open} season pass reward${open === 1 ? '' : 's'} to claim. Type ${t.prefix}passclaim`);
  }
}

await main();
