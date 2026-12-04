import { KEYS, ctx, fill, getVar, getSpawn, spawnExpired, deleteRow, onlineCount, pickCritter, startSpawn, broadcast } from './critter-helpers.js';

async function main() {
  const { config } = ctx();
  const nowMs = Date.now();

  // An uncaught critter whose time is up runs away.
  const { row, spawn } = await getSpawn();
  if (spawn) {
    if (!spawnExpired(spawn, nowMs)) {
      console.log(`chat-critters: ${spawn.name} is still out, no new spawn`);
      return;
    }
    await deleteRow(row);
    await broadcast(fill(config.fledMessage, { critter: spawn.name, rarity: spawn.rarity }));
    console.log(`chat-critters: ${spawn.name} ran away uncaught`);
  }

  const minOnline = Math.max(1, Math.floor(Number(config.minOnlinePlayers) || 1));
  const online = await onlineCount();
  if (online < minOnline) {
    console.log(`chat-critters: ${online} online, need ${minOnline}`);
    return;
  }

  if (config.requireRecentChat !== false) {
    const minutes = Math.max(1, Number(config.chatActivityMinutes) || 15);
    const { value } = await getVar(KEYS.lastChat);
    const last = value ? new Date(value).getTime() : NaN;
    if (!Number.isFinite(last) || nowMs - last > minutes * 60000) {
      console.log(`chat-critters: no chat in the last ${minutes} min, no spawn`);
      return;
    }
  }

  const chance = Math.min(100, Math.max(0, Number(config.spawnChancePercent ?? 40)));
  if (!(Math.random() * 100 < chance)) {
    console.log(`chat-critters: spawn roll missed (${chance}%)`);
    return;
  }

  const critter = pickCritter(config, nowMs);
  if (!critter) {
    console.error('chat-critters: no critters configured with a known rarity, nothing to spawn');
    return;
  }
  await startSpawn(critter, nowMs);
  console.log(`chat-critters: spawned ${critter.name} (${critter.rarity})`);
}

await main();
