import { data, takaro, checkPermission } from '@takaro/helpers';
import {
  getPlayerStats,
  setPlayerStats,
  recordKill,
  readConfig,
  isChatEvent,
  claimEvent,
  claimMilestone,
  getSettings,
  broadcast,
  postDiscord,
  discordName,
  rewardText,
} from './tracker-helpers.js';

async function main() {
  const { gameServerId, eventData, player, module: mod } = data;
  const config = readConfig(mod.userConfig);
  const moduleId = mod.moduleId;

  if (!player || !player.id) {
    console.log('on-kill: event without a known player, ignored');
    return;
  }
  if (isChatEvent(eventData)) {
    console.log('on-kill: event was read from a chat line, ignored (not a real kill)');
    return;
  }

  // PvP kills (victim has gameId) are handled by on-death hook; skip here.
  if (eventData && eventData.victim && eventData.victim.gameId) {
    console.log(`on-kill: skipping PvP kill, victim is a player (gameId=${eventData.victim.gameId})`);
    return;
  }

  const eventExtra = `${(eventData && eventData.entity) || ''}:${(eventData && eventData.weapon) || ''}`;
  if (!(await claimEvent(gameServerId, moduleId, player.id, 'k', eventData, eventExtra))) {
    console.log(`on-kill: kill by ${player.name} at ${eventData.timestamp} was already handled, ignored`);
    return;
  }

  // Fetch the player-on-gameserver record to check permissions
  let pog;
  try {
    pog = (await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(gameServerId, player.id)).data.data;
  } catch (err) {
    console.error(`on-kill: failed to fetch pog for player ${player.name}: ${err} — defaulting multiplier to 1`);
    pog = null;
  }

  // Determine multiplier from KILL_TRACKER_MULTIPLIER permission
  const multiplierPerm = pog ? checkPermission(pog, 'KILL_TRACKER_MULTIPLIER') : null;
  const multiplier = (multiplierPerm && multiplierPerm.count > 0) ? multiplierPerm.count : 1;

  const stats = await getPlayerStats(gameServerId, moduleId, player.id);

  const kill = recordKill(stats, 'mob', config, config.mobKillPoints, multiplier);
  const { pointsEarned } = kill;
  const { bonusAwarded, namedStreak, namedBonus } = await claimMilestone(gameServerId, moduleId, player.id, stats, kill);

  console.log(`on-kill: mob kill player=${player.name}, mobKills=${stats.mobKills}, streak=${stats.currentStreak}, pointsEarned=${pointsEarned}, bonus=${bonusAwarded}, namedBonus=${namedBonus}, totalPoints=${stats.points}`);

  // Save stats BEFORE any broadcasts so data is persisted even if broadcast fails
  await setPlayerStats(gameServerId, moduleId, player.id, stats);

  const streakBonus = bonusAwarded + namedBonus;
  const currencyName = config.awardCurrency && namedStreak ? (await getSettings(gameServerId)).currency : '';

  if (namedStreak) {
    if (config.streakBroadcast) {
      await broadcast(
        gameServerId,
        `${player.name} is on a ${stats.currentStreak}-kill streak: ${namedStreak.name}!${rewardText(streakBonus, config, currencyName)}`,
        `streak for ${player.name}`,
      );
    }
  } else if (bonusAwarded > 0 && config.streakBroadcast) {
    await broadcast(
      gameServerId,
      `${player.name} is on a ${stats.currentStreak}-mob-kill streak! (+${bonusAwarded} bonus points)`,
      `mob streak for ${player.name}`,
    );
  }

  const currency = pointsEarned + streakBonus;
  if (config.awardCurrency && currency > 0) {
    try {
      await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(gameServerId, player.id, {
        currency,
      });
    } catch (err) {
      console.error(`on-kill: failed to award currency to player ${player.name}: ${err}`);
    }
  }

  if ((namedStreak || bonusAwarded > 0) && config.discordPostStreaks) {
    await postDiscord(config, [
      `🔥 **${discordName(player.name)}** is on a ${stats.currentStreak}-kill streak${namedStreak ? `: **${discordName(namedStreak.name)}**` : ''}!${rewardText(streakBonus, config, currencyName)}`,
    ]);
  }
}

await main();
