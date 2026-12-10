import { data, takaro, TakaroUserError } from '@takaro/helpers';
import {
  createContext,
  texts,
  playerRows,
  parseRows,
  pointsOf,
  titleOf,
  ranking,
  unlocksOf,
  statLabel,
  statValue,
  rewardText,
  fmt,
  STATS,
} from './ach-helpers.js';

const pm = (msg) => data.pog.pm(msg);

async function showMine(ctx, t) {
  const parsed = parseRows(await playerRows(ctx, data.pog.playerId));
  const all = ctx.cfg.achievements;
  const done = all.filter((a) => parsed.unlocked.has(a.id)).length;
  const title = titleOf(ctx.cfg, parsed.unlocked);
  await pm(
    `Achievements: ${done}/${all.length} unlocked, ${fmt(pointsOf(ctx.cfg, parsed.unlocked))} points. Title: ${title || 'none yet'}.`,
  );
  for (const stat of STATS) {
    const list = all.filter((a) => a.stat === stat).sort((x, y) => x.threshold - y.threshold);
    if (!list.length) continue;
    const value = parsed.stats[stat];
    const next = list.find((a) => !parsed.unlocked.has(a.id));
    const label = `${statLabel(stat, t.currency)}: ${statValue(stat, value)}`;
    if (!next) {
      await pm(`${label} - all done!`);
      continue;
    }
    const reward = rewardText(next, t.currency);
    const status = value >= next.threshold ? 'unlocks at the next check' : `at ${statValue(stat, next.threshold)}`;
    await pm(`${label} - next: ${next.name} ${status}${reward ? ` (${reward})` : ''}`);
  }
  if (parsed.owed > 0) await pm(`Saved rewards waiting: ${fmt(parsed.owed)} ${t.currency} (paid as soon as the economy allows).`);
  await pm(`Type ${t.prefix}achievements all for every achievement, ${t.prefix}achievements top for the leaderboard.`);
}

async function showAll(ctx, t) {
  const parsed = parseRows(await playerRows(ctx, data.pog.playerId));
  await pm(`All achievements (${ctx.cfg.achievements.length}):`);
  for (const a of ctx.cfg.achievements) {
    const mark = parsed.unlocked.has(a.id) ? '[X]' : '[ ]';
    const reward = rewardText(a, t.currency);
    const goal = `${statValue(a.stat, a.threshold)} ${statLabel(a.stat, t.currency).toLowerCase()}`;
    await pm(`${mark} ${a.name}: ${goal}, ${fmt(a.points)} pts${reward ? `, ${reward}` : ''}`);
  }
}

async function names(playerIds) {
  const out = new Map();
  if (!playerIds.length) return out;
  try {
    const res = await takaro.player.playerControllerSearch({ filters: { id: playerIds }, limit: playerIds.length });
    for (const p of res.data.data) out.set(p.id, p.name);
  } catch (err) {
    console.error(`achievements: could not load player names: ${err?.message ?? err}`);
  }
  return out;
}

async function showTop(ctx, t) {
  // Points rows of offline players can be stale after a config change: the best candidates are
  // recomputed from their unlocks and the current config, then sorted again.
  const raw = await ranking(ctx);
  const cand = raw.slice(0, ctx.cfg.leaderboardSize * 3);
  const mineRaw = raw.find((r) => r.playerId === data.pog.playerId);
  if (mineRaw && !cand.includes(mineRaw)) cand.push(mineRaw);
  const unlocks = await unlocksOf(ctx, cand.map((r) => r.playerId));
  for (const r of cand) r.points = pointsOf(ctx.cfg, unlocks.get(r.playerId) ?? new Set());
  const ranked = [...cand.filter((r) => r.points > 0).sort((x, y) => y.points - x.points || (x.playerId < y.playerId ? -1 : 1)), ...raw.slice(cand.length).filter((r) => r !== mineRaw)];
  if (!ranked.length) {
    await pm(`Nobody has achievement points yet. Type ${t.prefix}achievements to see your next goals.`);
    return;
  }
  const top = ranked.slice(0, ctx.cfg.leaderboardSize);
  const nameOf = await names(top.map((r) => r.playerId));
  await pm('Top achievers:');
  for (const [i, r] of top.entries()) {
    const mine = unlocks.get(r.playerId) ?? new Set();
    const title = titleOf(ctx.cfg, mine);
    await pm(`${i + 1}. ${nameOf.get(r.playerId) ?? 'Unknown'}${title ? ` [${title}]` : ''} - ${fmt(r.points)} pts, ${mine.size} unlocked`);
  }
  const mine = ranked.findIndex((r) => r.playerId === data.pog.playerId);
  if (mine >= top.length) await pm(`You are #${mine + 1} with ${fmt(ranked[mine].points)} pts.`);
}

async function main() {
  const ctx = createContext(data);
  const t = await texts(ctx);
  if (!ctx.cfg.achievements.length) throw new TakaroUserError('No achievements are set up on this server yet.');
  const view = String(data.arguments?.view ?? 'me')
    .trim()
    .toLowerCase();
  if (view === 'top' || view === 'leaderboard' || view === 'lb') return showTop(ctx, t);
  if (view === 'all' || view === 'list') return showAll(ctx, t);
  if (view === 'me' || view === '' || view === '-') return showMine(ctx, t);
  throw new TakaroUserError(`Unknown option "${view}". Use ${t.prefix}achievements, ${t.prefix}achievements all or ${t.prefix}achievements top.`);
}

await main();
