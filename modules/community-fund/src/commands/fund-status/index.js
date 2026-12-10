// No permission check — fund status is intentionally public.
import { data } from '@takaro/helpers';
import { getFundTotal, getFundCycle, completeRounds, goalOf } from './fund-helpers.js';

async function main() {
  const { pog, player, gameServerId, module: mod } = data;

  const moduleId = mod.moduleId;

  // The pot can also grow from outside (wealth-tax pays into it): a full pot completes its round here.
  const goal = goalOf(mod.userConfig);
  const threshold = goal;
  if (goal > 0 && (await getFundTotal(gameServerId, moduleId)) >= goal) {
    await completeRounds(gameServerId, moduleId, mod.userConfig, player.name);
  }

  const [currentTotal, cycleCount] = await Promise.all([
    getFundTotal(gameServerId, moduleId),
    getFundCycle(gameServerId, moduleId),
  ]);

  const percent = threshold > 0 ? Math.floor((currentTotal / threshold) * 100) : 0;

  console.log(`Fund status: total=${currentTotal}, threshold=${threshold}, cycle=${cycleCount}, percent=${percent}`);

  await pog.pm(
    `Community Fund: ${currentTotal}/${threshold} (${percent}%) — Round #${cycleCount} (${cycleCount} completion${cycleCount !== 1 ? 's' : ''} total). See also: fund, fundhistory`,
  );
}

await main();
