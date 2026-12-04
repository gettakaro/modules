import { data } from '@takaro/helpers';
import {
  getSetting,
  takeTick,
  tryLock,
  releaseLock,
  onlinePogs,
  rowsFor,
  parseOwned,
  loadPending,
  businessTypes,
  incomePerInterval,
  vipBonus,
  capFor,
  addPending,
  pmTo,
  money,
  OWNED_KEY,
} from './ib-helpers.js';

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
  let ownedRows;
  try {
    const online = (await onlinePogs(gameServerId)).filter((p) => p.playerId);
    ownedRows = online.length && types.length ? await rowsFor(gameServerId, moduleId, OWNED_KEY, online.map((p) => p.playerId)) : new Map();
    owners = online.filter((p) => ownedRows.has(p.playerId));
  } catch (err) {
    // Nobody was paid yet: open the gate again so the next minute retries this interval.
    await releaseLock(tick);
    throw err;
  }

  let paidPlayers = 0;
  let paidTotal = 0;
  let text = null;
  for (const pog of owners) {
    // The player's lock keeps this read-and-add apart from collect (and its undo) and from an
    // overlapping run of the next interval. A busy player is skipped this round.
    let lock = null;
    try {
      const income = incomePerInterval(types, parseOwned(ownedRows.get(pog.playerId)), vipBonus(pog));
      if (income <= 0) continue;
      lock = await tryLock(pog.playerId);
      if (!lock) {
        console.log(`idle-business: ${pog.playerId} busy, skipped this round`);
        continue;
      }
      const cap = capFor(income, cfg);
      const current = await loadPending(pog.playerId);
      const add = Math.min(income, Math.max(0, cap - current));
      if (add <= 0) continue;
      await addPending(gameServerId, moduleId, pog.playerId, add);
      paidPlayers += 1;
      paidTotal += add;
      if (cfg.notifyWhenFull && current + add >= cap) {
        if (!text) {
          const [prefix, currencyName] = await Promise.all([getSetting('commandPrefix', gameServerId), getSetting('currencyName', gameServerId)]);
          text = { prefix, currencyName };
        }
        await pmTo(gameServerId, pog.gameId, `Your businesses are full with ${money(cap, text.currencyName)} waiting. Type ${text.prefix}collect`);
      }
    } catch (err) {
      console.error(`idle-business: income for ${pog.playerId} failed: ${err?.message ?? err}`);
    } finally {
      await releaseLock(lock);
    }
  }
  console.log(`idle-business: ${paidPlayers} online owners earned ${paidTotal} in total`);
}

await main();
