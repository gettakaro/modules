import { data, takaro, checkPermission } from '@takaro/helpers';
import {
  getPlayerStats,
  updatePlayerStats,
  bookKill,
  readConfig,
  isRealEvent,
  claimDeath,
  takeStreak,
  shutdownBonus,
  claimShutdownCooldown,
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
    console.log('on-death: event without a known player, ignored');
    return;
  }
  if (!isRealEvent(eventData, 'death')) {
    console.log('on-death: the log line of this event only quotes a death (chat or command echo), ignored');
    return;
  }

  // Process victim (the player who died); if this throws, attacker processing still runs below
  let endedStreak = 0;
  try {
    const seen = await getPlayerStats(gameServerId, moduleId, player.id);
    if (!(await claimDeath(gameServerId, moduleId, player.id, eventData, seen))) {
      console.log(`on-death: this death of ${player.name} was already handled, ignored`);
      return;
    }

    // The streak is taken off its atomic counter: only this death can end it, whatever else runs now.
    let taken = null;
    if (config.streakResetOnDeath) {
      try {
        taken = await takeStreak(gameServerId, moduleId, player.id, seen);
        endedStreak = taken.ended;
      } catch (err) {
        console.error(`on-death: streak counter not available for ${player.name}, no shutdown bonus for this death: ${err}`);
      }
    }

    const victimStats = await updatePlayerStats(gameServerId, moduleId, player.id, (s) => {
      s.deaths += 1;
      s.points = Math.max(0, s.points - config.deathPenalty);
      if (config.streakResetOnDeath) {
        s.currentStreak = taken ? taken.remaining : 0;
        if (taken) s.streakV = 2;
      }
      if (eventData && eventData.timestamp) s.lastDeathTs = String(eventData.timestamp);
    });
    console.log(`on-death: victim=${player.name}, deaths=${victimStats.deaths}, points=${victimStats.points}, streak=${victimStats.currentStreak}, endedStreak=${endedStreak}`);
  } catch (err) {
    console.error(`on-death: failed to process victim stats for ${player.name}: ${err} — continuing to attacker processing`);
  }

  // Process attacker if there is one and they are not the victim (suicide check)
  const attackerGameId = eventData && eventData.attacker && eventData.attacker.gameId;
  const victimGameId = (eventData && eventData.player && eventData.player.gameId) || (data.pog && data.pog.gameId) || player.gameId;
  if (!attackerGameId || String(attackerGameId) === String(victimGameId)) {
    // No attacker, or self-kill — done
    return;
  }

  // Look up attacker by gameId on this game server
  let attackerPog;
  try {
    const searchResult = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
      filters: {
        gameId: [String(attackerGameId)],
        gameServerId: [gameServerId],
      },
    });
    attackerPog = searchResult.data.data.length > 0 ? searchResult.data.data[0] : null;
  } catch (err) {
    console.error(`on-death: failed to look up attacker with gameId=${attackerGameId}: ${err}`);
    return;
  }

  if (!attackerPog) {
    console.log(`on-death: attacker gameId=${attackerGameId} not found in Takaro — skipping PvP attribution`);
    return;
  }
  if (attackerPog.playerId === player.id) {
    console.log(`on-death: ${player.name} killed themselves — no PvP kill`);
    return;
  }

  const attackerName = attackerPog.player?.name || (eventData.attacker && eventData.attacker.name) || attackerGameId;

  // Determine attacker multiplier
  const multiplierPerm = checkPermission(attackerPog, 'KILL_TRACKER_MULTIPLIER');
  const multiplier = (multiplierPerm && multiplierPerm.count > 0) ? multiplierPerm.count : 1;

  // Shutdown: this death ended a streak (taken above), and the killer is not on cooldown for this victim.
  let shutdown = false;
  let shutdownPoints = 0;
  if (config.shutdownEnabled && config.streakResetOnDeath && endedStreak >= config.shutdownMinStreak) {
    try {
      shutdown = await claimShutdownCooldown(gameServerId, moduleId, attackerPog.playerId, player.id, config);
    } catch (err) {
      console.error(`on-death: shutdown cooldown gate failed, no shutdown bonus: ${err}`);
    }
    if (shutdown) shutdownPoints = shutdownBonus(config, endedStreak);
  }

  // Stats are saved inside bookKill, BEFORE any broadcast or payout
  const kill = await bookKill(gameServerId, moduleId, attackerPog.playerId, 'pvp', config, config.pvpKillPoints, multiplier, shutdownPoints);
  const { stats: attackerStats, pointsEarned, bonusAwarded, namedStreak, namedBonus } = kill;

  console.log(`on-death: attacker=${attackerName}, pvpKills=${attackerStats.pvpKills}, streak=${attackerStats.currentStreak}, pointsEarned=${pointsEarned}, bonus=${bonusAwarded}, namedBonus=${namedBonus}, shutdown=${shutdown ? `${endedStreak} (+${shutdownPoints})` : 'no'}, totalPoints=${attackerStats.points}`);

  const streakBonus = bonusAwarded + namedBonus;
  const milestone = Boolean(namedStreak) || bonusAwarded > 0;
  const currencyName = config.awardCurrency && (milestone || shutdown) ? await getCurrencyName(gameServerId) : '';
  const discordLines = [];

  if (config.discordPostPvpKills) {
    discordLines.push(`⚔️ **${discordName(attackerName)}** killed **${discordName(player.name)}**`);
  }

  if (namedStreak) {
    if (config.streakBroadcast) {
      await broadcast(
        gameServerId,
        `${attackerName} is on a ${attackerStats.currentStreak}-kill streak: ${namedStreak.name}!${rewardText(streakBonus, config, currencyName)}`,
        `streak for ${attackerName}`,
      );
    }
  } else if (bonusAwarded > 0 && config.streakBroadcast) {
    await broadcast(
      gameServerId,
      `${attackerName} is on a ${attackerStats.currentStreak}-PvP-kill streak! (+${bonusAwarded} bonus points)`,
      `streak for ${attackerName}`,
    );
  }
  if (milestone && config.discordPostStreaks) {
    discordLines.push(
      `🔥 **${discordName(attackerName)}** is on a ${attackerStats.currentStreak}-kill streak${namedStreak ? `: **${discordName(namedStreak.name)}**` : ''}!${rewardText(streakBonus, config, currencyName)}`,
    );
  }

  if (config.killBroadcast) {
    try {
      await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
        message: `${attackerName} eliminated ${player.name} in PvP! (+${pointsEarned} points)`,
        opts: {},
      });
    } catch (err) {
      console.error(`on-death: failed to broadcast PvP kill for ${attackerName}: ${err}`);
    }
  }

  if (shutdown) {
    if (config.shutdownBroadcast) {
      await broadcast(
        gameServerId,
        `${attackerName} ended ${player.name}'s ${endedStreak}-kill streak${rewardText(shutdownPoints, config, currencyName)}`,
        `shutdown by ${attackerName}`,
      );
    }
    if (config.discordPostShutdowns) {
      discordLines.push(
        `🛑 **${discordName(attackerName)}** ended **${discordName(player.name)}**'s ${endedStreak}-kill streak${rewardText(shutdownPoints, config, currencyName)}`,
      );
    }
  }

  const currency = pointsEarned + streakBonus + shutdownPoints;
  if (config.awardCurrency && currency > 0) {
    try {
      await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(gameServerId, attackerPog.playerId, {
        currency,
      });
    } catch (err) {
      console.error(`on-death: failed to award currency to attacker ${attackerName}: ${err}`);
    }
  }

  await postDiscord(config, discordLines);
}

await main();
