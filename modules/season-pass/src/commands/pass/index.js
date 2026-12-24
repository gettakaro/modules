import { data, TakaroUserError } from '@takaro/helpers';
import {
  createContext,
  loadState,
  graceSeasons,
  claimUntil,
  rulesOf,
  playerSnapshot,
  openRewards,
  hasPremium,
  canUse,
  texts,
  pmTo,
  fmt,
  formatDuration,
  dayKey,
} from './sp-helpers.js';

async function main() {
  const { pog } = data;
  const ctx = createContext(data);
  if (!canUse(ctx, pog)) throw new TakaroUserError('You do not have permission to use the season pass.');
  const t = await texts(ctx);
  const { state } = await loadState(ctx);
  const snap = await playerSnapshot(ctx, pog.playerId);
  const premium = hasPremium(pog);
  const grace = graceSeasons(ctx, state);
  const season = state.current;

  let open = snap.pending.length + snap.owed.length;
  let locked = 0;
  for (const s of [...grace, season].filter(Boolean)) {
    const res = openRewards(rulesOf(ctx, s), s, snap, premium);
    open += res.open;
    locked += res.locked;
  }

  if (!season) {
    await pmTo(ctx, pog.gameId, 'No season is running right now. Season XP is not counted until the next season starts.');
    if (grace.length > 0 && open > 0) {
      // The window that closes first.
      const left = formatDuration(Math.min(...grace.map(claimUntil)) - ctx.nowMs);
      const from = grace.length === 1 ? grace[0].name : 'earlier seasons';
      await pmTo(ctx, pog.gameId, `You have ${open} unclaimed reward${open === 1 ? '' : 's'} from ${from}. Type ${t.prefix}passclaim (${left} left).`);
    }
    return;
  }

  const cfg = ctx.cfg;
  const rules = rulesOf(ctx, season);
  const xp = snap.xp.get(season.id) ?? 0;
  const { reached } = openRewards(rules, season, snap, premium);
  const next = reached >= rules.tierCount ? 'Top tier reached.' : `${fmt((reached + 1) * rules.xpPerTier - xp)} XP to tier ${reached + 1}.`;
  await pmTo(
    ctx,
    pog.gameId,
    `${season.name}: tier ${reached}/${rules.tierCount}, ${fmt(xp)} XP. ${next} Ends in ${formatDuration(season.endMs - ctx.nowMs)}.`,
  );

  const today = cfg.dailyXpCap > 0 ? `Today: ${fmt(Math.min(cfg.dailyXpCap, snap.dayXp.get(`${season.id}:${dayKey(ctx)}`) ?? 0))}/${fmt(cfg.dailyXpCap)} XP. ` : '';
  await pmTo(ctx, pog.gameId, `${today}Premium pass: ${premium ? 'active' : 'not active'}. Rewards: ${t.prefix}passrewards`);

  if (season.graceDays === 0 && cfg.claimGraceDays > 0) {
    await pmTo(ctx, pog.gameId, `This season has no claim window: claim with ${t.prefix}passclaim before it ends.`);
  }
  if (open > 0) {
    await pmTo(ctx, pog.gameId, `Rewards to claim: ${open}. Type ${t.prefix}passclaim`);
  } else if (locked > 0) {
    await pmTo(ctx, pog.gameId, `${locked} premium reward${locked === 1 ? ' is' : 's are'} waiting for you: get the premium pass to claim ${locked === 1 ? 'it' : 'them'}.`);
  }
}

await main();
