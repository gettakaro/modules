import { data, takaro, TakaroUserError } from '@takaro/helpers';
import {
  TELEPORT_PERMISSION,
  requirePermission,
  loadContext,
  money,
  safeAmount,
  formatDuration,
  freshPog,
  pmTo,
  charge,
  pay,
  getMarriage,
  takeTeleportCooldown,
  teleportCooldownLeft,
  releaseGate,
} from './marriage-helpers.js';

// While one partnertp runs, a second one of the same player is refused (no double charge).
const MIN_GATE_MS = 15000;

async function main() {
  const { pog } = data;
  const cfg = data.module.userConfig;
  requirePermission(TELEPORT_PERMISSION, 'You do not have permission to teleport to your partner.');
  const { prefix, currencyName, economy } = await loadContext();

  const marriage = await getMarriage(pog.playerId);
  if (!marriage) throw new TakaroUserError(`You are not married. Propose with ${prefix}marry <player>.`);

  const partner = await freshPog(marriage.partnerId);
  const name = marriage.partnerName;
  if (!partner?.online) throw new TakaroUserError(`${name} is not online.`);
  if (partner.positionX === undefined || partner.positionX === null) {
    throw new TakaroUserError(`The server does not know where ${name} is yet. Try again in a moment.`);
  }

  const cooldownMs = safeAmount(cfg.teleportCooldownMinutes) * 60000;
  const left = await teleportCooldownLeft(pog.playerId);
  if (left > 0) throw new TakaroUserError(`You can teleport to your partner again in ${formatDuration(left)}.`);

  const cost = economy ? safeAmount(cfg.teleportCost) : 0;
  if (cost > 0) {
    const balance = (await freshPog(pog.playerId)).currency ?? 0;
    if (balance < cost) {
      throw new TakaroUserError(`A teleport to your partner costs ${money(cost, currencyName)} and you have ${money(balance, currencyName)}.`);
    }
  }

  // The gate is the cooldown: atomic, so two partnertp at once cannot both pass.
  const gate = await takeTeleportCooldown(pog.playerId, Math.max(cooldownMs, MIN_GATE_MS));
  if (!gate) throw new TakaroUserError('You just teleported to your partner. Wait a moment.');
  let done = false;
  try {
    if (!(await charge(pog.playerId, cost))) {
      throw new TakaroUserError(`A teleport to your partner costs ${money(cost, currencyName)} and you cannot pay it.`);
    }
    try {
      await takaro.gameserver.gameServerControllerTeleportPlayer(data.gameServerId, pog.playerId, {
        x: partner.positionX,
        y: partner.positionY,
        z: partner.positionZ,
        ...(partner.dimension ? { dimension: partner.dimension } : {}),
      });
    } catch (err) {
      console.log(`marriage: teleport failed: ${err?.message ?? err}`);
      const refunded = await pay(pog.playerId, cost, 'partnertp refund');
      if (!refunded) throw new TakaroUserError('The teleport failed and refunding the cost failed. Please tell an admin.');
      throw new TakaroUserError('The teleport failed. This server may not support teleporting players. You were not charged.');
    }
    done = true;
  } finally {
    if (!done || cooldownMs === 0) await releaseGate(gate);
  }

  const paid = cost > 0 ? ` (${money(cost, currencyName)})` : '';
  await data.player.pm(`Teleported to ${name}${paid}.`);
  await pmTo(partner.gameId, `${data.player.name} teleported to you.`);
}

await main();
