import { data, TakaroUserError } from '@takaro/helpers';
import { createContext, loadState, playerSnapshot, rulesOf, rewardFor, describeReward, tierOf, canUse, texts, pmTo, fmt, PAGE_LINES } from './sp-helpers.js';

async function main() {
  const { pog, arguments: args } = data;
  const ctx = createContext(data);
  if (!canUse(ctx, pog)) throw new TakaroUserError('You do not have permission to use the season pass.');
  const t = await texts(ctx);
  const { state } = await loadState(ctx);
  // The running season's own rewards; between seasons, what the next season would pay.
  const cfg = state.current ? rulesOf(ctx, state.current) : ctx.cfg;
  const pages = Math.ceil(cfg.tierCount / PAGE_LINES);

  let page = Math.floor(Number(args?.page) || 0);
  let reached = null;
  if (state.current) {
    const snap = await playerSnapshot(ctx, pog.playerId);
    reached = tierOf(cfg, snap.xp.get(state.current.id) ?? 0);
  }
  // No page given: the page with the player's next tier.
  if (page < 1) page = Math.min(pages, Math.floor((reached ?? 0) / PAGE_LINES) + 1);
  if (page > pages) throw new TakaroUserError(`There ${pages === 1 ? 'is only 1 page' : `are only ${pages} pages`}. Try ${t.prefix}passrewards ${pages}`);

  const title = state.current ? `${state.current.name} rewards` : 'Season pass rewards';
  const you = reached === null ? '' : ` You are tier ${reached}.`;
  await pmTo(ctx, pog.gameId, `${title}, page ${page}/${pages} (${fmt(cfg.xpPerTier)} XP per tier).${you}`);
  const first = (page - 1) * PAGE_LINES + 1;
  for (let tier = first; tier < first + PAGE_LINES && tier <= cfg.tierCount; tier++) {
    const free = await describeReward(rewardFor(cfg, tier, 'f'), t.currency);
    const premium = await describeReward(rewardFor(cfg, tier, 'p'), t.currency);
    await pmTo(ctx, pog.gameId, `Tier ${tier}: free ${free} | premium ${premium}`);
  }
  if (page < pages) await pmTo(ctx, pog.gameId, `Next page: ${t.prefix}passrewards ${page + 1}`);
}

await main();
