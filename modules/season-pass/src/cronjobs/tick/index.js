import { data } from '@takaro/helpers';
import { createContext, loadState, startSeason, endSeason, announceStart, announceEnd, announceClosedEarly, ranking, takeTick, onlinePogs, grantXp, dailyLogin } from './sp-helpers.js';

const BATCH = 8;
// A run may take 30 s: stop handing out playtime well before that.
const TIME_BUDGET_MS = 18000;

/** Ends a season whose time is up and (auto restart) starts the next one. Returns the running season or null. */
async function rollSeason(ctx) {
  const loaded = await loadState(ctx);
  const { current, stopped } = loaded.state;
  if (current && ctx.nowMs >= current.endMs) {
    // Two small searches, read before the next season takes over the board.
    const standings = await ranking(ctx, current).catch(() => []);
    const res = await endSeason(ctx, loaded, { restart: ctx.cfg.autoRestart, stopped: false });
    if (!res) return (await loadState(ctx)).state.current;
    await announceEnd(ctx, res.ended, standings);
    await announceClosedEarly(ctx);
    if (res.next) await announceStart(ctx, res.next);
    return res.next;
  }
  if (!current && !stopped && ctx.cfg.autoRestart) {
    const season = await startSeason(ctx, loaded);
    if (!season) return (await loadState(ctx)).state.current;
    await announceClosedEarly(ctx);
    await announceStart(ctx, season);
    return season;
  }
  return current;
}

async function tickPlayer(ctx, season, pog, playtimeXp, checkLogin) {
  if (playtimeXp > 0) {
    try {
      await grantXp(ctx, season, pog.playerId, playtimeXp, { pog });
    } catch (err) {
      console.error(`season-pass: playtime XP failed for ${pog.playerId}: ${err?.message ?? err}`);
    }
  }
  if (!checkLogin) return;
  try {
    await dailyLogin(ctx, season, pog);
  } catch (err) {
    console.error(`season-pass: daily login XP failed for ${pog.playerId}: ${err?.message ?? err}`);
  }
}

async function main() {
  const ctx = createContext(data);
  const started = Date.now();
  const blocks = await takeTick(ctx);
  if (blocks === null) {
    console.log('season-pass: another run already handled this 5-minute slot');
    return;
  }
  const season = await rollSeason(ctx);
  if (!season) {
    console.log('season-pass: no season is running, no XP counted');
    return;
  }
  const playtimeXp = blocks * ctx.cfg.playtimeXp;
  // Players who stay online past the daily reset get their daily XP from the first run of each hour.
  const checkLogin = ctx.cfg.dailyLoginXp > 0 && new Date(ctx.nowMs).getUTCMinutes() < 5;
  if (playtimeXp <= 0 && !checkLogin) {
    console.log(`season-pass: tick, nothing to hand out this run, ${season.name}`);
    return;
  }
  const pogs = await onlinePogs(ctx);
  // Start at a different player every run, so a cut-off run never skips the same players twice.
  const offset = pogs.length ? Math.floor(ctx.nowMs / 300000) % pogs.length : 0;
  const order = [...pogs.slice(offset), ...pogs.slice(0, offset)];
  let done = 0;
  for (let i = 0; i < order.length; i += BATCH) {
    if (Date.now() - started > TIME_BUDGET_MS) {
      console.error(`season-pass: tick ran out of time, ${order.length - done} of ${order.length} players missed this run's playtime XP`);
      break;
    }
    const batch = order.slice(i, i + BATCH);
    await Promise.all(batch.map((pog) => tickPlayer(ctx, season, pog, playtimeXp, checkLogin)));
    done += batch.length;
  }
  console.log(`season-pass: tick, ${done} online player(s), ${playtimeXp} playtime XP each, ${season.name}`);
}

await main();
