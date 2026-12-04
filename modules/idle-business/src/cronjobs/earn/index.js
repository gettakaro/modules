import { data, checkPermission } from '@takaro/helpers';
import {
  getSetting,
  takeTick,
  tryLock,
  releaseLock,
  onlinePogs,
  rowsFor,
  parseOwned,
  pendingValue,
  businessTypes,
  incomePerInterval,
  vipBonus,
  capFor,
  addPending,
  pmTo,
  money,
  OWNED_KEY,
  PENDING_KEY,
  USE_PERMISSION,
} from './ib-helpers.js';

// Players handled at once. Each one makes a few calls, so this stays well under the sandbox's 16.
const BATCH = 5;

async function main() {
  const { gameServerId, module: mod } = data;
  const cfg = mod.userConfig;
  const moduleId = mod.moduleId;

  if (String(await getSetting('economyEnabled', gameServerId)) !== 'true') return;
  // Runs every minute; only the first run of each income interval pays.
  const tick = await takeTick(gameServerId, moduleId, cfg.incomeIntervalMinutes, Date.now());
  if (!tick) return;

  const types = businessTypes(cfg);
  let owners;
  try {
    // Players without the play permission (blocked, punished) do not earn.
    const online = (await onlinePogs(gameServerId)).filter((p) => p.playerId && checkPermission(p, USE_PERMISSION));
    const ownedRows = online.length && types.length ? await rowsFor(gameServerId, moduleId, OWNED_KEY, online.map((p) => p.playerId)) : new Map();
    owners = online.filter((p) => ownedRows.has(p.playerId));
  } catch (err) {
    // Nobody was paid yet: open the gate again so the next minute retries this interval.
    await releaseLock(tick);
    throw err;
  }

  const stats = { players: 0, total: 0, text: null };
  // A player busy with a command is tried once more at the end, so a collect does not cost a round.
  const busy = await earnAll(owners, types, cfg, stats);
  const stillBusy = busy.length ? await earnAll(busy, types, cfg, stats) : [];
  for (const pog of stillBusy) console.log(`idle-business: ${pog.playerId} busy, skipped this round`);
  console.log(`idle-business: ${stats.players} online owners earned ${stats.total} in total`);
}

/** Adds one round of income for each player, in small parallel batches. Returns the players that were busy. */
async function earnAll(pogs, types, cfg, stats) {
  const busy = [];
  for (let i = 0; i < pogs.length; i += BATCH) {
    busy.push(...(await earnBatch(pogs.slice(i, i + BATCH), types, cfg, stats)));
  }
  return busy;
}

async function earnBatch(pogs, types, cfg, stats) {
  const { gameServerId, module: mod } = data;
  const moduleId = mod.moduleId;
  const busy = [];
  // The player's lock keeps this read-and-add apart from collect / buy / sell (and their undo).
  const locks = await Promise.all(
    pogs.map((pog) =>
      tryLock(pog.playerId).catch((err) => {
        console.error(`idle-business: lock for ${pog.playerId} failed: ${err?.message ?? err}`);
        return null;
      }),
    ),
  );
  const locked = pogs.filter((pog, i) => {
    if (!locks[i]) busy.push(pog);
    return Boolean(locks[i]);
  });
  try {
    if (!locked.length) return busy;
    const ids = locked.map((p) => p.playerId);
    // Read under the lock: a business sold a moment ago no longer earns.
    const [ownedRows, pendingRows] = await Promise.all([
      rowsFor(gameServerId, moduleId, OWNED_KEY, ids),
      rowsFor(gameServerId, moduleId, PENDING_KEY, ids),
    ]);
    await Promise.all(
      locked.map(async (pog) => {
        try {
          const income = incomePerInterval(types, parseOwned(ownedRows.get(pog.playerId)), vipBonus(pog));
          if (income <= 0) return;
          const cap = capFor(income, cfg);
          const current = pendingValue(pendingRows.get(pog.playerId));
          const add = Math.min(income, Math.max(0, cap - current));
          if (add <= 0) return;
          await addPending(gameServerId, moduleId, pog.playerId, add);
          stats.players += 1;
          stats.total += add;
          if (cfg.notifyWhenFull && current + add >= cap) {
            // Shared promise: loaded once per run, not once per player.
            stats.text ??= Promise.all([getSetting('commandPrefix', gameServerId), getSetting('currencyName', gameServerId)]);
            const [prefix, currencyName] = await stats.text;
            await pmTo(gameServerId, pog.gameId, `Your businesses are full with ${money(cap, currencyName)} waiting. Type ${prefix}collect`);
          }
        } catch (err) {
          console.error(`idle-business: income for ${pog.playerId} failed: ${err?.message ?? err}`);
        }
      }),
    );
  } catch (err) {
    console.error(`idle-business: income batch failed: ${err?.message ?? err}`);
  } finally {
    await Promise.all(locks.map((lock) => releaseLock(lock)));
  }
  return busy;
}

await main();
