import { data, takaro, checkPermission } from '@takaro/helpers';
import {
  bookKill,
  readConfig,
  isRealEvent,
  getCurrencyName,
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
  if (!isRealEvent(eventData, 'kill')) {
    console.log('on-kill: the log line of this event only quotes a kill (chat or command echo), ignored');
    return;
  }

  // PvP kills (victim has gameId) are handled by on-death hook; skip here.
  if (eventData && eventData.victim && eventData.victim.gameId) {
    console.log(`on-kill: skipping PvP kill, victim is a player (gameId=${eventData.victim.gameId})`);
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

  // Stats are saved inside bookKill, BEFORE any broadcast or payout
  const kill = await bookKill(gameServerId, moduleId, player.id, 'mob', config, config.mobKillPoints, multiplier);
  const { stats, pointsEarned, bonusAwarded, namedStreak, namedBonus } = kill;

  console.log(`on-kill: mob kill player=${player.name}, mobKills=${stats.mobKills}, streak=${stats.currentStreak}, pointsEarned=${pointsEarned}, bonus=${bonusAwarded}, namedBonus=${namedBonus}, totalPoints=${stats.points}`);

  const streakBonus = bonusAwarded + namedBonus;
  const milestone = Boolean(namedStreak) || bonusAwarded > 0;
  const currencyName = config.awardCurrency && milestone ? await getCurrencyName(gameServerId) : '';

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

  if (milestone && config.discordPostStreaks) {
    await postDiscord(config, [
      `🔥 **${discordName(player.name)}** is on a ${stats.currentStreak}-kill streak${namedStreak ? `: **${discordName(namedStreak.name)}**` : ''}!${rewardText(streakBonus, config, currencyName)}`,
    ]);
  }
}

await main();
