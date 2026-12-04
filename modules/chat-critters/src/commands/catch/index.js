import { data, TakaroUserError } from '@takaro/helpers';
import {
  KEYS,
  PERMS,
  ctx,
  hasPerm,
  textContext,
  restOfLine,
  norm,
  fill,
  getVar,
  getSpawn,
  spawnExpired,
  increment,
  deleteRow,
  broadcast,
  pmLines,
} from './critter-helpers.js';

const DAY_MS = 24 * 3600 * 1000;

async function main() {
  const { player, pog, arguments: args } = data;
  const { config } = ctx();
  const nowMs = Date.now();

  if (!hasPerm(pog, PERMS.play)) throw new TakaroUserError('You are not allowed to catch critters.');

  const cooldownSeconds = Math.max(0, Math.floor(Number(config.guessCooldownSeconds) || 0));
  const { row: cdRow } = await getVar(KEYS.cooldown, player.id);
  if (cdRow && cdRow.expiresAt && new Date(cdRow.expiresAt).getTime() > nowMs) {
    const left = Math.ceil((new Date(cdRow.expiresAt).getTime() - nowMs) / 1000);
    throw new TakaroUserError(`Slow down! You can guess again in ${left}s.`);
  }

  const { prefix } = await textContext();
  const guess = restOfLine(prefix, args?.name);
  if (!norm(guess)) throw new TakaroUserError(`Type ${prefix}catch <critter name> when a wild critter appears.`);

  const { spawn } = await getSpawn();
  if (!spawn) throw new TakaroUserError('There is no wild critter around right now.');
  if (spawnExpired(spawn, nowMs)) throw new TakaroUserError(`Too late, the wild ${spawn.name} ran away.`);

  if (norm(guess) !== spawn.key) {
    if (cooldownSeconds > 0) {
      // Atomic and self-expiring: the row disappears when the cooldown ends.
      await increment(KEYS.cooldown, 1, {
        playerId: player.id,
        expiresAt: new Date(nowMs + cooldownSeconds * 1000).toISOString(),
      });
    }
    const wait = cooldownSeconds > 0 ? ` You can guess again in ${cooldownSeconds}s.` : '';
    throw new TakaroUserError(`That is not its name.${wait}`);
  }

  // Claim gate: the increment is atomic, so exactly one catcher sees 1.
  const gate = await increment(`${KEYS.claimPrefix}${spawn.id}`, 1, {
    expiresAt: new Date(nowMs + DAY_MS).toISOString(),
  });
  if (gate.value !== 1) throw new TakaroUserError(`Too slow! Someone else caught the ${spawn.name}.`);

  let owned;
  try {
    owned = await increment(`${KEYS.countPrefix}${spawn.key}`, 1, { playerId: player.id });
  } catch (err) {
    // Could not store it: open the gate again so the critter can still be caught.
    console.error(`chat-critters: storing catch failed: ${err?.message ?? err}`);
    await deleteRow(gate.row);
    throw new TakaroUserError('Something went wrong, the critter is still out there. Try again!');
  }

  // Remove the spawn only if it is still this one (a new spawn may already have replaced it).
  const { row: current, spawn: still } = await getSpawn();
  if (current && still && still.id === spawn.id) await deleteRow(current);

  await broadcast(fill(config.caughtMessage, { player: player.name, critter: spawn.name, rarity: spawn.rarity }));
  await pmLines(pog, [`You now have ${owned.value}x ${spawn.name}. See them with ${prefix}critters.`]);
  console.log(`chat-critters: ${player.name} caught ${spawn.name} (${spawn.rarity}), spawn ${spawn.id}`);
}

await main();
