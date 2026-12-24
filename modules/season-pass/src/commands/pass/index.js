import { data, TakaroUserError } from '@takaro/helpers';
import {
  createContext,
  loadState,
  graceSeason,
  playerSnapshot,
  openRewards,
  hasPremium,
  canUse,
  texts,
  pmTo,
  fmt,
  formatDuration,
  dayKey,
  DAY_MS,
} from './sp-helpers.js';

async function main() {
  const { pog } = data;
  const ctx = createContext(data);
  if (!canUse(ctx, pog)) throw new TakaroUserError('You do not have permission to use the season pass.');
  const t = await texts(ctx);
  const { state } = await loadState(ctx);
  const snap = await playerSnapshot(ctx, pog.playerId);
  const premium = hasPremium(pog);
  const grace = graceSeason(ctx, state);
  const season = state.current;

  let open = snap.pending.length;
  let locked = 0;
  for (const s of [grace, season].filter(Boolean)) {
    const res = openRewards(ctx.cfg, s, snap, premium);
    open += res.open;
    locked += res.locked;
  }

  if (!season) {
    await pmTo(ctx, pog.gameId, 'No season is running right now. Season XP is not counted until the next season starts.');
    if (grace && open > 0) {
      const left = formatDuration(grace.endedMs + ctx.cfg.claimGraceDays * DAY_MS - ctx.nowMs);
      await pmTo(ctx, pog.gameId, `You have ${open} unclaimed reward${open === 1 ? '' : 's'} from ${grace.name}. Type ${t.prefix}passclaim (${left} left).`);
    }
    return;
  }

  const cfg = ctx.cfg;
  const xp = snap.xp.get(season.id) ?? 0;
  const { reached } = openRewards(cfg, season, snap, premium);
  const next = reached >= cfg.tierCount ? 'Top tier reached.' : `${fmt((reached + 1) * cfg.xpPerTier - xp)} XP to tier ${reached + 1}.`;
  await pmTo(
    ctx,
    pog.gameId,
    `${season.name}: tier ${reached}/${cfg.tierCount}, ${fmt(xp)} XP. ${next} Ends in ${formatDuration(season.endMs - ctx.nowMs)}.`,
  );

  const today = cfg.dailyXpCap > 0 ? `Today: ${fmt(Math.min(cfg.dailyXpCap, snap.dayXp.get(`${season.id}:${dayKey(ctx)}`) ?? 0))}/${fmt(cfg.dailyXpCap)} XP. ` : '';
  await pmTo(ctx, pog.gameId, `${today}Premium pass: ${premium ? 'active' : 'not active'}. Rewards: ${t.prefix}passrewards`);

  if (open > 0) {
    await pmTo(ctx, pog.gameId, `Rewards to claim: ${open}. Type ${t.prefix}passclaim`);
  } else if (locked > 0) {
    await pmTo(ctx, pog.gameId, `${locked} premium reward${locked === 1 ? ' is' : 's are'} waiting for you: get the premium pass to claim ${locked === 1 ? 'it' : 'them'}.`);
  }
}

await main();
