import { data, takaro } from '@takaro/helpers';
import {
  deliverPendingItems,
  fill,
  getContext,
  hasKit,
  kitClaimed,
  kitWindow,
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

  // Items kept from an earlier kit are delivered even when the player lost the tier: they already earned them.
  const delivered = await deliverPendingItems(gameServerId, moduleId, player.id);
  if (delivered > 0) await pm(gameServerId, pog.gameId, `You received ${delivered} kit item(s) that could not be given before.`);

  const tier = playerTier(config, pog);
  if (!tier) return;
  const ctx = await getContext(gameServerId);
  const values = { player: player.name, tierName: tier.name, prefix: ctx.prefix };

  await runJoinCommands(gameServerId, tier, player, pog);

  const welcome = fill(tier.joinMessage, values);
  if (welcome) await pm(gameServerId, pog.gameId, welcome);

  if (config.announceJoins === true) {
    const line = fill(config.announceMessage ?? '{tierName} {player} joined the server.', values);
    if (line) await takaro.gameserver.gameServerControllerSendMessage(gameServerId, { message: line });
  }

  if (config.remindKitOnJoin !== false && hasKit(tier, ctx.economyOn)) {
    const window = kitWindow(tier, Date.now());
    if (!(await kitClaimed(window, gameServerId, moduleId, player.id))) {
      await pm(gameServerId, pog.gameId, `Your ${tier.name} kit is ready: type ${ctx.prefix}perkkit to claim it.`);
    }
  }
}

await main();
