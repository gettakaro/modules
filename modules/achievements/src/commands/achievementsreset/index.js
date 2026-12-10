import { data, takaro, checkPermission, TakaroUserError } from '@takaro/helpers';
import { createContext, playerRows, playerName, STAT_PREFIX, UNLOCK_PREFIX, LASTDAY_KEY, POINTS_KEY, MANAGE_PERMISSION } from './ach-helpers.js';

async function main() {
  const { pog, arguments: args } = data;
  if (!checkPermission(pog, MANAGE_PERMISSION)) {
    throw new TakaroUserError('You do not have permission to reset achievements.');
  }
  const target = args?.player;
  if (!target || !target.playerId) throw new TakaroUserError('Name the player to reset.');
  const ctx = createContext(data);
  // Stats, unlocks, points and the day marker go. Owed money, items not yet given and vote / PvP gates stay:
  // they are rewards already earned or protection against double counting.
  const rows = (await playerRows(ctx, target.playerId)).filter((r) => {
    const key = String(r.key);
    return key.startsWith(STAT_PREFIX) || key.startsWith(UNLOCK_PREFIX) || key === LASTDAY_KEY || key === POINTS_KEY;
  });
  let failed = 0;
  for (const row of rows) {
    try {
      await takaro.variable.variableControllerDelete(row.id);
    } catch (err) {
      failed++;
      console.error(`achievements: reset could not delete ${row.key} of ${target.playerId}: ${err?.message ?? err}`);
    }
  }
  const name = await playerName(target.playerId);
  if (failed) {
    throw new TakaroUserError(`Reset of ${name} was not complete (${failed} row(s) left). Try again.`);
  }
  await pog.pm(`Reset the achievements of ${name}: stats, points and unlocks are gone, rewards can be earned again.`);
}

await main();
