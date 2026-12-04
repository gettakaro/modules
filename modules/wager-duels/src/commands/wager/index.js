import { data, checkPermission, TakaroUserError } from '@takaro/helpers';
import {
  readConfig,
  loadContext,
  requireUse,
  money,
  formatDuration,
  USE_PERMISSION,
  freshPog,
  playerName,
  hasSlot,
  takeSlot,
  takeIncoming,
  takeCooldown,
  releaseGate,
  createDuel,
  pmTo,
} from './wager-helpers.js';

async function main() {
  const { pog, player, module: mod, arguments: args } = data;
  requireUse(pog);
  const cfg = readConfig(mod);
  const { prefix, currency } = await loadContext(true);
  const usage = `Usage: ${prefix}wager <player> <amount>`;

  const target = args.target;
  if (!target || !target.playerId) throw new TakaroUserError(usage);
  if (target.playerId === pog.playerId) throw new TakaroUserError('You cannot wager against yourself.');

  const stake = Number(args.amount);
  if (!Number.isInteger(stake) || stake <= 0) {
    throw new TakaroUserError(`The amount must be a whole number above 0. ${usage}`);
  }
  if (stake < cfg.minStake) throw new TakaroUserError(`The smallest wager is ${money(cfg.minStake, currency)}.`);
  if (stake > cfg.maxStake) throw new TakaroUserError(`The biggest wager is ${money(cfg.maxStake, currency)}.`);

  const [targetPog, targetName, mine] = await Promise.all([
    freshPog(target.playerId),
    playerName(target.playerId),
    freshPog(pog.playerId),
  ]);
  if (!targetPog || !targetPog.online) throw new TakaroUserError(`${targetName} is not online.`);
  if (!checkPermission(targetPog, USE_PERMISSION)) throw new TakaroUserError(`${targetName} cannot take part in wager duels.`);
  const have = (mine && mine.currency) || 0;
  if (have < stake) {
    throw new TakaroUserError(`You need ${money(stake, currency)} to make this wager. You have ${money(have, currency)}.`);
  }

  // Atomic gates, in order: cooldown, my duel slot, the target's one waiting challenge.
  let cooldown = null;
  let slot = null;
  let incoming = null;
  let created = false;
  try {
    if (cfg.cooldownMinutes > 0) {
      cooldown = await takeCooldown(pog.playerId, cfg);
      if (!cooldown) throw new TakaroUserError('You made a wager recently. Wait a few minutes before the next one.');
    }
    slot = await takeSlot(pog.playerId, cfg);
    if (!slot) {
      throw new TakaroUserError(`You already have a wager duel. Check it with ${prefix}wagers.`);
    }
    if (await hasSlot(target.playerId)) throw new TakaroUserError(`${targetName} is already in a wager duel.`);
    incoming = await takeIncoming(target.playerId, cfg);
    if (!incoming) throw new TakaroUserError(`${targetName} already has a challenge waiting. Try again later.`);

    const now = Date.now();
    await createDuel({
      id: `${now.toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`,
      status: 'pending',
      stake,
      challengerId: pog.playerId,
      challengerName: player.name,
      challengerGameId: pog.gameId,
      targetId: target.playerId,
      targetName,
      targetGameId: targetPog.gameId,
      createdAt: new Date(now).toISOString(),
      acceptBy: new Date(now + cfg.acceptMinutes * 60000).toISOString(),
      fightEndsAt: null,
      armed: false,
      held: { challenger: false, target: false },
    });
    created = true;
  } finally {
    if (!created) {
      await releaseGate(incoming);
      await releaseGate(slot);
      await releaseGate(cooldown);
    }
  }

  const window = formatDuration(cfg.acceptMinutes * 60000);
  await pog.pm(`You challenged ${targetName} to a wager duel for ${money(stake, currency)}. They have ${window} to accept.`);
  await pmTo(targetPog.gameId, `${player.name} challenges you to a PvP duel for ${money(stake, currency)} each. Winner takes the pot.`);
  await pmTo(targetPog.gameId, `Type ${prefix}acceptwager within ${window} to fight, or ${prefix}declinewager to say no.`);
}

await main();
