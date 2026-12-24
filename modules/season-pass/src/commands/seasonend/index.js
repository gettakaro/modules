import { data, TakaroUserError } from '@takaro/helpers';
import { createContext, loadState, endSeason, ranking, announceEnd, closedEarlyNote, announceClosedEarly, canManage, texts, pmTo } from './sp-helpers.js';

async function main() {
  const { pog } = data;
  if (!canManage(pog)) throw new TakaroUserError('You do not have permission to end a season.');
  const ctx = createContext(data);
  const t = await texts(ctx);
  const loaded = await loadState(ctx);
  if (!loaded.state.current) throw new TakaroUserError(`No season is running. Start one with ${t.prefix}seasonstart`);
  // Ended by hand: the next season only starts with seasonstart, also when auto restart is on.
  const standings = await ranking(ctx, loaded.state.current).catch(() => []);
  const res = await endSeason(ctx, loaded, { restart: false, stopped: true });
  if (!res) throw new TakaroUserError('Someone else just changed the season. Check with ' + t.prefix + 'pass');
  await announceEnd(ctx, res.ended, standings);
  await pmTo(ctx, pog.gameId, `${res.ended.name} ended. Start the next season with ${t.prefix}seasonstart`);
  await announceClosedEarly(ctx);
  if (closedEarlyNote(ctx)) await pmTo(ctx, pog.gameId, closedEarlyNote(ctx));
}

await main();
