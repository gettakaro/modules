import { data } from '@takaro/helpers';
import {
  createContext,
  takeTick,
  onlinePogs,
  addStat,
  playerRows,
  parseRows,
  countDay,
  sweep,
  deliverDue,
  payOwed,
  healPoints,
} from './ach-helpers.js';

const BATCH = 8;

async function tickPlayer(ctx, pog, minutes) {
  try {
    await addStat(ctx, pog.playerId, 'playtimeMinutes', minutes, { pog });
    let parsed = parseRows(await playerRows(ctx, pog.playerId));
    if (await countDay(ctx, pog.playerId, parsed, pog)) parsed = parseRows(await playerRows(ctx, pog.playerId));
    const swept = await sweep(ctx, pog.playerId, parsed, pog);
    if (swept.includes('won')) parsed = parseRows(await playerRows(ctx, pog.playerId));
    // Rows saved in this run were just tried: they wait for the next tick.
    const due = parsed.due.filter((row) => !ctx.savedDue.has(String(row.key)));
    if (due.length) await deliverDue(ctx, pog.playerId, due, pog);
    await healPoints(ctx, pog.playerId, parsed);
  } catch (err) {
    console.error(`achievements: tick failed for ${pog.playerId}: ${err?.message ?? err}`);
  }
}

async function main() {
  const ctx = createContext(data);
  const minutes = await takeTick(ctx);
  if (minutes === null) {
    console.log('achievements: another run already handled this 5-minute slot');
    return;
  }
  const pogs = await onlinePogs(ctx);
  console.log(`achievements: tick, ${pogs.length} online, ${minutes} minute(s) of playtime each`);
  // Players in small parallel batches (each player's calls stay in order): keeps big servers inside
  // the run time and under the sandbox limit of 16 requests at once.
  for (let i = 0; i < pogs.length; i += BATCH) {
    await Promise.all(pogs.slice(i, i + BATCH).map((pog) => tickPlayer(ctx, pog, minutes)));
  }
  await payOwed(ctx);
}

await main();
