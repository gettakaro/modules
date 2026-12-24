import { data, TakaroUserError } from '@takaro/helpers';
import { createContext, loadState, startSeason, announceStart, closedEarlyNote, announceClosedEarly, canManage, texts, pmTo, formatDuration } from './sp-helpers.js';

async function main() {
  const { pog, arguments: args } = data;
  if (!canManage(pog)) throw new TakaroUserError('You do not have permission to start a season.');
  const ctx = createContext(data);
  const t = await texts(ctx);
  const raw = Number(args?.days) || 0;
  if (!Number.isInteger(raw) || raw < 0 || raw > 365) {
    throw new TakaroUserError(`The length must be a whole number of days from 1 to 365. Use: ${t.prefix}seasonstart [days]`);
  }
  const loaded = await loadState(ctx);
  const running = loaded.state.current;
  if (running) {
    throw new TakaroUserError(
      `${running.name} is already running (ends in ${formatDuration(running.endMs - ctx.nowMs)}). End it first with ${t.prefix}seasonend`,
    );
  }
  const season = await startSeason(ctx, loaded, raw || undefined);
  if (!season) throw new TakaroUserError('Someone else just changed the season. Check with ' + t.prefix + 'pass');
  await announceStart(ctx, season);
  await pmTo(ctx, pog.gameId, `${season.name} started. It ends in ${formatDuration(season.endMs - ctx.nowMs)}.`);
  await announceClosedEarly(ctx);
  if (closedEarlyNote(ctx)) await pmTo(ctx, pog.gameId, closedEarlyNote(ctx));
  if (season.graceDays === 0 && ctx.cfg.claimGraceDays > 0) {
    await pmTo(ctx, pog.gameId, 'Note: this season has no claim window, because 6 ended seasons are still open for claims.');
  }
}

await main();
