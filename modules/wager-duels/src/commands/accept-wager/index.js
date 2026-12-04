import { data, takaro, TakaroUserError } from '@takaro/helpers';
import {
  readConfig,
  loadContext,
  requireUse,
  money,
  formatDuration,
  listDuels,
  takeSlot,
  releaseGate,
  releaseIncoming,
  takeOpenGate,
  saveDuel,
  holdStake,
  settleDuel,
  pmTo,
  broadcast,
} from './wager-helpers.js';

/** Best effort: a game or connector that cannot teleport just fights where the players stand. */
async function teleportToArena(duel, cfg) {
  if (!cfg.arena) return true;
  let ok = true;
  const pairs = [
    [duel.challengerId, cfg.arena[0]],
    [duel.targetId, cfg.arena[1]],
  ];
  for (const [playerId, spot] of pairs) {
    try {
      await takaro.gameserver.gameServerControllerTeleportPlayer(data.gameServerId, playerId, spot);
    } catch (err) {
      ok = false;
      console.log(`wager-duels: arena teleport of ${playerId} failed: ${err?.message ?? err}`);
    }
  }
  return ok;
}

async function main() {
  const { pog, module: mod } = data;
  requireUse(pog);
  const cfg = readConfig(mod);
  const ctx = await loadContext(true);
  const { prefix, currency } = ctx;

  const duels = await listDuels();
  const duel = duels.find((d) => d.status === 'pending' && d.targetId === pog.playerId);
  if (!duel) throw new TakaroUserError('Nobody has challenged you to a wager duel right now.');
  if (Date.now() > new Date(duel.acceptBy).getTime()) {
    throw new TakaroUserError(`The challenge from ${duel.challengerName} has expired.`);
  }

  const slot = await takeSlot(pog.playerId, cfg);
  if (!slot) {
    const own = duels.find((d) => d.challengerId === pog.playerId);
    if (own && own.status === 'pending') {
      throw new TakaroUserError(`You have your own open challenge to ${own.targetName}. Cancel it with ${prefix}cancelwager first.`);
    }
    throw new TakaroUserError(`You are already in a wager duel. Check it with ${prefix}wagers.`);
  }

  // Closes the pending phase: a decline, cancel or expiry running now cannot also close it.
  if (!(await takeOpenGate(duel))) {
    await releaseGate(slot);
    throw new TakaroUserError(`The challenge from ${duel.challengerName} was just cancelled.`);
  }

  // Mark the duel accepted BEFORE any money moves, so the timeout cron can always refund what was held.
  const now = Date.now();
  duel.status = 'active';
  duel.acceptedAt = new Date(now).toISOString();
  duel.fightEndsAt = new Date(now + cfg.fightMinutes * 60000).toISOString();
  duel.armed = false;
  duel.held = { challenger: false, target: false };
  await saveDuel(duel);
  await releaseIncoming(pog.playerId);

  if (!(await holdStake(duel.challengerId, duel.stake))) {
    await settleDuel(duel, { refund: `${duel.challengerName} cannot cover the ${money(duel.stake, currency)} stake. The duel is off.` }, ctx, cfg);
    return;
  }
  duel.held.challenger = true;
  await saveDuel(duel);

  if (!(await holdStake(duel.targetId, duel.stake))) {
    await settleDuel(duel, { refund: `${duel.targetName} cannot cover the ${money(duel.stake, currency)} stake. The duel is off.` }, ctx, cfg);
    return;
  }
  duel.held.target = true;
  duel.armed = true; // from now on kills, disconnects and the timeout may settle it
  await saveDuel(duel);

  const window = formatDuration(cfg.fightMinutes * 60000);
  const pot = money(duel.stake * 2, currency);
  const teleported = cfg.arena ? await teleportToArena(duel, cfg) : null;
  for (const gameId of [duel.challengerGameId, duel.targetGameId]) {
    await pmTo(gameId, `Wager duel on: ${duel.challengerName} vs ${duel.targetName}, pot ${pot}. Kill your opponent within ${window}.`);
    if (teleported === false) await pmTo(gameId, 'The arena teleport did not work here. Fight where you are.');
    await pmTo(gameId, 'No kill in time = both stakes refunded.');
  }
  if (cfg.announce) {
    await broadcast(`Wager duel: ${duel.challengerName} vs ${duel.targetName} for a ${pot} pot!`);
  }
}

await main();
