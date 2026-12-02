import { data, takaro } from '@takaro/helpers';
import {
  acquireRunLock, readConfig, getMarketRow, parseMarket, findStock, listPortfolioRows, parsePortfolio, getDividendsRow,
  parseDividends, poolFrom, saveVar, broadcast, getServerTexts, formatAmount, onlineGameIds, DIVIDENDS_KEY,
} from './stx-helpers.js';

const RUN_LOCK_MS = 10 * 60 * 1000;
// The sandbox allows at most 16 requests in flight.
const BATCH = 8;

async function main() {
  const { gameServerId, module: mod } = data;
  const moduleId = mod.moduleId;
  const cfg = readConfig(mod.userConfig);
  const { currency, economyEnabled } = await getServerTexts(gameServerId);
  if (!economyEnabled) {
    console.log('stock-exchange: economy disabled, no dividends');
    return;
  }
  // Two runs at once (a manual trigger during the scheduled run) would both pay the same pool.
  if (!(await acquireRunLock(gameServerId, moduleId, 'dividends', RUN_LOCK_MS))) {
    console.log('stock-exchange: a dividend run is already going, skipped');
    return;
  }

  const market = parseMarket(await getMarketRow(gameServerId, moduleId));
  const rows = await listPortfolioRows(gameServerId, moduleId);
  const portfolios = rows.map((r) => ({ playerId: r.playerId, ...parsePortfolio(r) }));
  const divRow = await getDividendsRow(gameServerId, moduleId);
  const ledger = parseDividends(divRow);
  const { pool } = poolFrom(portfolios, ledger);
  const budget = Math.floor((pool * cfg.dividendPayoutPercent) / 100);
  if (budget < 1) {
    console.log(`stock-exchange: fee pool ${pool}, nothing to pay`);
    return;
  }

  const now = Date.now();
  const streakMs = cfg.holdStreakDays * 86400000;
  const minHoldMs = cfg.dividendMinHoldHours * 3600000;
  const holders = [];
  for (const p of portfolios) {
    let weight = 0;
    let bonus = false;
    for (const [id, h] of Object.entries(p.holdings)) {
      const stock = findStock(id, cfg, market);
      if (!stock || stock.delisted) continue;
      const held = h.holdSince ? now - Date.parse(h.holdSince) : 0;
      // Shares bought just before the run do not count: no buying in at 19:59 to skim the pool.
      if (minHoldMs > 0 && !(held >= minHoldMs)) continue;
      let w = stock.price * h.shares;
      if (cfg.holdStreakDays > 0 && held >= streakMs) {
        w *= 1 + cfg.holdBonusPercent / 100;
        bonus = true;
      }
      weight += w;
    }
    if (weight > 0 && p.playerId) holders.push({ ...p, weight, bonus });
  }
  const totalWeight = holders.reduce((s, h) => s + h.weight, 0);
  if (totalWeight <= 0) {
    console.log('stock-exchange: no shareholders, the pool stays');
    return;
  }

  const payouts = holders
    .map((h) => ({ ...h, amount: Math.floor((budget * h.weight) / totalWeight) }))
    .filter((h) => h.amount > 0);
  const total = payouts.reduce((s, h) => s + h.amount, 0);
  if (total < 1) return;

  // Book the payout first, so a crash halfway can never pay the same pool twice.
  const entry = {
    paid: ledger.paid + total,
    runs: ledger.runs + 1,
    lastAt: new Date().toISOString(),
    lastAmount: total,
    lastHolders: payouts.length,
  };
  const divRowId = await saveVar(divRow, { gameServerId, moduleId }, DIVIDENDS_KEY, entry);

  const paid = [];
  let failed = 0;
  for (let i = 0; i < payouts.length; i += BATCH) {
    const batch = payouts.slice(i, i + BATCH);
    const results = await Promise.allSettled(
      batch.map((h) =>
        takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(gameServerId, h.playerId, {
          currency: h.amount,
          reason: 'Stock dividend',
        }),
      ),
    );
    results.forEach((r, j) => {
      if (r.status === 'fulfilled') {
        paid.push(batch[j]);
      } else {
        failed += batch[j].amount;
        console.error(`stock-exchange: dividend ${batch[j].amount} to ${batch[j].playerId} failed: ${r.reason}`);
      }
    });
  }

  // Unpaid dividends go back into the pool instead of vanishing.
  if (failed > 0) {
    try {
      await saveVar({ id: divRowId }, null, DIVIDENDS_KEY, {
        ...entry,
        paid: entry.paid - failed,
        lastAmount: total - failed,
        lastHolders: paid.length,
      });
    } catch (err) {
      console.error(`stock-exchange: could not return ${failed} unpaid dividends to the pool: ${err}`);
    }
  }
  if (!paid.length) return;

  try {
    const online = await onlineGameIds(gameServerId);
    for (const h of paid) {
      const gameId = online.get(h.playerId);
      if (!gameId) continue;
      const bonusText = h.bonus ? ' Hold bonus included.' : '';
      await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
        message: `Stock dividend: +${formatAmount(h.amount)} ${currency} from the trade fee pool.${bonusText}`,
        opts: { recipient: { gameId } },
      });
    }
  } catch (err) {
    console.log(`stock-exchange: could not PM dividends: ${err}`);
  }
  const sum = paid.reduce((s, h) => s + h.amount, 0);
  await broadcast(gameServerId, `Stock dividends paid: ${formatAmount(sum)} ${currency} to ${paid.length} shareholders.`);
}

await main();
