import { data, TakaroUserError } from '@takaro/helpers';
import { createContext, loadState, ranking, namesOf, tierOf, rulesOf, playerSnapshot, canUse, texts, pmTo, fmt, PAGE_LINES, TOP_SIZE } from './sp-helpers.js';

async function main() {
  const { pog, arguments: args } = data;
  const ctx = createContext(data);
  if (!canUse(ctx, pog)) throw new TakaroUserError('You do not have permission to use the season pass.');
  const t = await texts(ctx);
  const { state } = await loadState(ctx);
  // Between seasons the last season's final standings stay visible.
  const season = state.current || state.previous;
  if (!season) throw new TakaroUserError('No season has been played yet.');

  const rules = rulesOf(ctx, season);
  const rows = await ranking(ctx, season);
  if (rows.length === 0) {
    await pmTo(ctx, pog.gameId, `${season.name}: nobody has season XP yet. Be the first!`);
    return;
  }
  const pages = Math.ceil(rows.length / PAGE_LINES);
  const page = Math.max(1, Math.floor(Number(args?.page) || 1));
  if (page > pages) throw new TakaroUserError(`There ${pages === 1 ? 'is only 1 page' : `are only ${pages} pages`}. Try ${t.prefix}passtop ${pages}`);

  const shown = rows.slice((page - 1) * PAGE_LINES, page * PAGE_LINES);
  const names = await namesOf(shown.map((r) => r.playerId));
  await pmTo(ctx, pog.gameId, `${state.current ? 'Top' : 'Final standings'} of ${season.name}, page ${page}/${pages}:`);
  for (let i = 0; i < shown.length; i++) {
    const r = shown[i];
    await pmTo(ctx, pog.gameId, `${(page - 1) * PAGE_LINES + i + 1}. ${names.get(r.playerId) || 'Unknown'} - tier ${tierOf(rules, r.xp)} (${fmt(r.xp)} XP)`);
  }
  if (shown.some((r) => r.playerId === pog.playerId)) return;
  const mine = rows.findIndex((r) => r.playerId === pog.playerId);
  if (mine >= 0) {
    await pmTo(ctx, pog.gameId, `Your rank: ${mine + 1} (tier ${tierOf(rules, rows[mine].xp)}, ${fmt(rows[mine].xp)} XP).`);
    return;
  }
  // The board only keeps the best players: everyone else sees their own numbers.
  const xp = (await playerSnapshot(ctx, pog.playerId)).xp.get(season.id) ?? 0;
  if (xp > 0) await pmTo(ctx, pog.gameId, `You: tier ${tierOf(rules, xp)} (${fmt(xp)} XP), not in the top ${TOP_SIZE} yet.`);
}

await main();
