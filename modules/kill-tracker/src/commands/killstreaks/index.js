import { data, takaro, TakaroUserError, checkPermission } from '@takaro/helpers';
import { getAllPlayerStats, readConfig, getSettings, pmLines, oneLine } from './tracker-helpers.js';

const TOP_SIZE = 5;

async function main() {
  const { pog, player, gameServerId, module: mod } = data;
  const config = readConfig(mod.userConfig);

  if (!checkPermission(pog, 'KILL_TRACKER_VIEW_STATS')) {
    throw new TakaroUserError('You do not have permission to view kill streaks.');
  }

  const allStats = await getAllPlayerStats(gameServerId, mod.moduleId);
  const mine = allStats.find((entry) => entry.playerId === player.id);
  const myStreak = mine ? Number(mine.stats.currentStreak) || 0 : 0;
  const active = allStats
    .filter((entry) => Number(entry.stats.currentStreak) > 0)
    .sort((a, b) => b.stats.currentStreak - a.stats.currentStreak || b.stats.bestStreak - a.stats.bestStreak);

  const nameOf = (streak) => {
    const reached = config.namedStreaks.filter((s) => s.kills <= streak);
    return reached.length > 0 ? ` (${reached[reached.length - 1].name})` : '';
  };

  const lines = [];
  if (active.length === 0) {
    lines.push('Nobody is on a kill streak right now.');
  } else {
    lines.push(`=== Top kill streaks right now (${config.streakKillTypes === 'pvp' ? 'PvP kills' : 'all kills'}) ===`);
    const top = active.slice(0, TOP_SIZE);
    for (let i = 0; i < top.length; i++) {
      let name = top[i].playerId;
      try {
        name = (await takaro.player.playerControllerGetOne(top[i].playerId)).data.data.name || name;
      } catch (err) {
        console.error(`killstreaks: failed to resolve name for player ${top[i].playerId}: ${err}`);
      }
      const streak = top[i].stats.currentStreak;
      lines.push(`#${i + 1} ${oneLine(name)}: ${streak} ${streak === 1 ? 'kill' : 'kills'}${nameOf(streak)}`);
    }
  }

  const next = config.namedStreaks.find((s) => s.kills > myStreak);
  const best = mine ? Number(mine.stats.bestStreak) || 0 : 0;
  lines.push(
    `Your streak: ${myStreak}${nameOf(myStreak)} | Best: ${best}${next ? ` | Next: ${next.name} at ${next.kills} kills` : ''}`,
  );
  if (myStreak === 0) {
    const { prefix } = await getSettings(gameServerId);
    lines.push(`Get a kill to start a streak. ${prefix}stats shows all your numbers.`);
  }

  console.log(`killstreaks: player=${player.name}, active=${active.length}, own=${myStreak}`);
  await pmLines(pog, lines);
}

await main();
