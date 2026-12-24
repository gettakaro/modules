import { data, takaro, checkPermission } from '@takaro/helpers';
import {
  bookDeath,
  bookKill,
  readConfig,
  isRealEvent,
  shutdownBonus,
  claimShutdownCooldown,
  releaseShutdownCooldown,
  wasNotSaved,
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

  // Process victim (the player who died). Takaro runs a hook once (no retries), so a death that could
  // not be saved must not cost the killer the kill: the plain PvP kill is still booked below, without a
  // shutdown bonus (the streak of the victim was not reset and can still be ended later).
  let endedStreak = 0;
  try {
    const booked = await bookDeath(gameServerId, moduleId, player.id, config, eventData);
    if (!booked) {
      console.log(`on-death: this death of ${player.name} was already counted, ignored`);
      return;
    }
    // Only a streak that was really reset (and saved) counts as ended.
    endedStreak = booked.endedStreak;
    console.log(`on-death: victim=${player.name}, deaths=${booked.stats.deaths}, points=${booked.stats.points}, streak=${booked.stats.currentStreak}, endedStreak=${endedStreak}`);
  } catch (err) {
    console.error(`on-death: the death of ${player.name} was not saved (no death counted, no shutdown bonus), the kill is still credited: ${err}`);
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

  // Shutdown: this death ended a streak (saved above), and the killer is not on cooldown for this victim.
  let shutdown = false;
  let shutdownPoints = 0;
  let cooldown = { state: 'none', rowId: null };
  if (config.shutdownEnabled && config.streakResetOnDeath && endedStreak >= config.shutdownMinStreak) {
    try {
      cooldown = await claimShutdownCooldown(gameServerId, moduleId, attackerPog.playerId, player.id, config);
      shutdown = cooldown.state !== 'blocked';
    } catch (err) {
      console.error(`on-death: shutdown cooldown gate failed, no shutdown bonus: ${err}`);
    }
    if (shutdown) shutdownPoints = shutdownBonus(config, endedStreak);
  }

  // Stats are saved inside bookKill, BEFORE any broadcast or payout. Not saved = nothing booked, nothing paid.
  let kill;
  try {
    kill = await bookKill(gameServerId, moduleId, attackerPog.playerId, 'pvp', config, config.pvpKillPoints, multiplier, shutdownPoints);
  } catch (err) {
    // Certainly not booked: the killer must not be left with a cooldown for a bonus they did not get.
    // After any other error the save may have gone through, so the cooldown stays.
    if (cooldown.state === 'free' && wasNotSaved(err)) await releaseShutdownCooldown(cooldown.rowId);
    console.error(`on-death: failed to save the kill of ${attackerName}, nothing paid: ${err}`);
    throw err;
  }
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
