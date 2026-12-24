import { data, takaro, checkPermission } from '@takaro/helpers';
import {
  getPlayerStats,
  setPlayerStats,
  recordKill,
  readConfig,
  isChatEvent,
  claimEvent,
  claimMilestone,
  shutdownBonus,
  claimShutdown,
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
    console.log('on-death: event without a known player, ignored');
    return;
  }
  if (isChatEvent(eventData)) {
    console.log('on-death: event was read from a chat line, ignored (not a real death)');
    return;
  }
  if (!(await claimEvent(gameServerId, moduleId, player.id, 'd', eventData))) {
    console.log(`on-death: death of ${player.name} at ${eventData.timestamp} was already handled, ignored`);
    return;
  }

  // Process victim (the player who died); if this throws, attacker processing still runs below
  let endedStreak = 0;
  try {
    const victimStats = await getPlayerStats(gameServerId, moduleId, player.id);
    const streakBefore = victimStats.currentStreak;
    victimStats.deaths += 1;
    victimStats.points = Math.max(0, victimStats.points - config.deathPenalty);

    if (config.streakResetOnDeath) {
      victimStats.currentStreak = 0;
    }

    console.log(`on-death: victim=${player.name}, deaths=${victimStats.deaths}, points=${victimStats.points}, streak=${victimStats.currentStreak}`);
    await setPlayerStats(gameServerId, moduleId, player.id, victimStats);
    // Only a streak that was really reset (and saved) counts as ended.
    if (config.streakResetOnDeath) endedStreak = streakBefore;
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

  const attackerStats = await getPlayerStats(gameServerId, moduleId, attackerPog.playerId);
  const kill = recordKill(attackerStats, 'pvp', config, config.pvpKillPoints, multiplier);
  const { pointsEarned } = kill;
  const { bonusAwarded, namedStreak, namedBonus } = await claimMilestone(gameServerId, moduleId, attackerPog.playerId, attackerStats, kill);

  // Shutdown: the victim's streak ended by another player. The claim is atomic, so it is paid once.
  let shutdown = false;
  let shutdownPoints = 0;
  if (config.shutdownEnabled && config.streakResetOnDeath && endedStreak >= config.shutdownMinStreak) {
    try {
      shutdown = await claimShutdown(gameServerId, moduleId, attackerPog.playerId, player.id, config);
    } catch (err) {
      console.error(`on-death: shutdown gate failed, no shutdown bonus: ${err}`);
    }
    if (shutdown) {
      shutdownPoints = shutdownBonus(config, endedStreak);
      attackerStats.points += shutdownPoints;
    }
  }

  console.log(`on-death: attacker=${attackerName}, pvpKills=${attackerStats.pvpKills}, streak=${attackerStats.currentStreak}, pointsEarned=${pointsEarned}, bonus=${bonusAwarded}, namedBonus=${namedBonus}, shutdown=${shutdown ? `${endedStreak} (+${shutdownPoints})` : 'no'}, totalPoints=${attackerStats.points}`);

  // Save stats BEFORE any broadcasts so data is persisted even if broadcast fails
  await setPlayerStats(gameServerId, moduleId, attackerPog.playerId, attackerStats);

  const streakBonus = bonusAwarded + namedBonus;
  const needsCurrencyName = config.awardCurrency && (namedStreak || shutdown);
  const currencyName = needsCurrencyName ? (await getSettings(gameServerId)).currency : '';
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
  if ((namedStreak || bonusAwarded > 0) && config.discordPostStreaks) {
    discordLines.push(
      `🔥 **${discordName(attackerName)}** is on a ${attackerStats.currentStreak}-kill streak${namedStreak ? `: **${discordName(namedStreak.name)}**` : ''}!${rewardText(streakBonus, config, currencyName)}`,
    );
  }

  if (config.killBroadcast) {
    await broadcast(gameServerId, `${attackerName} eliminated ${player.name} in PvP! (+${pointsEarned} points)`, `PvP kill for ${attackerName}`);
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
