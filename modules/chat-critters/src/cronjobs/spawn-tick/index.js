import {
  KEYS,
  ctx,
  fill,
  getSpawn,
  spawnExpired,
  deleteRow,
  closeSpawn,
  increment,
  chattedSince,
  onlineCount,
  pickCritter,
  startSpawn,
  broadcast,
} from './critter-helpers.js';

const TICK_MS = 5 * 60000;

async function main() {
  const { config } = ctx();
  const nowMs = Date.now();

  // One run per 5-minute tick: a retried or overlapping run cannot spawn a second critter.
  // The 30s shift keeps a run that fires slightly early in its own tick; a late one (up to 4.5 min) stays too.
  const tick = Math.floor((nowMs + 30000) / TICK_MS);
  const gate = await increment(`${KEYS.tickPrefix}${tick}`, 1, { expiresAt: new Date(nowMs + 2 * TICK_MS).toISOString() });
  if (gate.value !== 1) {
    console.log(`chat-critters: tick ${tick} already ran, skipping`);
    return;
  }

  // An uncaught critter whose time is up runs away.
  const { row, spawn } = await getSpawn();
  if (spawn) {
    if (!spawnExpired(spawn, nowMs)) {
      console.log(`chat-critters: ${spawn.name} is still out, no new spawn`);
      return;
    }
    const fled = await closeSpawn(spawn, nowMs);
    await deleteRow(row);
    if (fled) {
      await broadcast(fill(config.fledMessage, { critter: spawn.name, rarity: spawn.rarity }));
      console.log(`chat-critters: ${spawn.name} ran away uncaught`);
    }
  }

  const minOnline = Math.max(1, Math.floor(Number(config.minOnlinePlayers) || 1));
  const online = await onlineCount();
  if (online < minOnline) {
    console.log(`chat-critters: ${online} online, need ${minOnline}`);
    return;
  }

  if (config.requireRecentChat !== false) {
    const minutes = Math.max(1, Number(config.chatActivityMinutes) || 15);
    if (!(await chattedSince(nowMs - minutes * 60000))) {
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
  if (!(await startSpawn(critter, nowMs))) return;
  console.log(`chat-critters: spawned ${critter.name} (${critter.rarity})`);
}

await main();
