import { data, takaro } from '@takaro/helpers';
import {
  hasPendingItems,
  fill,
  getContext,
  hasKit,
  kitReadyAt,
  playerTier,
  pm,
  runJoinCommands,
} from './perks-helpers.js';

async function main() {
  const { gameServerId, player, module: mod } = data;
  const config = mod.userConfig;
  const moduleId = mod.moduleId;
  if (!player) return;

  let pog = data.pog;
  if (!pog) {
    pog = (await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(gameServerId, player.id)).data.data;
  }

  const ctx = await getContext(gameServerId);

  // Kept items are handed out by perkkit, not here: on join the player may not have spawned yet.
  try {
    if (await hasPendingItems(gameServerId, moduleId, player.id)) {
      await pm(gameServerId, pog.gameId, `You have kit items waiting: type ${ctx.prefix}perkkit to get them.`);
    }
  } catch (err) {
    console.error(`role-perks: could not check kept items of ${player.id}: ${err}`);
  }

  const tier = playerTier(config, pog);
  if (!tier) return;
  const values = { player: player.name, tierName: tier.name, prefix: ctx.prefix };

  await runJoinCommands(gameServerId, tier, player, pog);

  const welcome = fill(tier.joinMessage, values);
  if (welcome) await pm(gameServerId, pog.gameId, welcome);

  if (config.announceJoins === true) {
    const line = fill(config.announceMessage ?? '{tierName} {player} joined the server.', values);
    if (line) {
      try {
        await takaro.gameserver.gameServerControllerSendMessage(gameServerId, { message: line });
      } catch (err) {
        console.error(`role-perks: join announcement failed: ${err}`);
      }
    }
  }

  if (config.remindKitOnJoin !== false && hasKit(tier, ctx.economyOn)) {
    if ((await kitReadyAt(tier, gameServerId, moduleId, player.id, Date.now())) === null) {
      await pm(gameServerId, pog.gameId, `Your ${tier.name} kit is ready: type ${ctx.prefix}perkkit to claim it.`);
    }
  }
}

await main();
