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

async function step(name, pog, fn) {
  try {
    return await fn();
  } catch (err) {
    console.error(`achievements: tick ${name} failed for ${pog.playerId}: ${err?.message ?? err}`);
    return undefined;
  }
}

/** Each step on its own: one failing step never blocks saved rewards or the points repair. */
async function tickPlayer(ctx, pog, minutes) {
  const id = pog.playerId;
  await step('playtime', pog, () => addStat(ctx, id, 'playtimeMinutes', minutes, { pog }));
  const load = () => step('read', pog, async () => parseRows(await playerRows(ctx, id)));
  let parsed = await load();
  if (!parsed) return;
  if (await step('day', pog, () => countDay(ctx, id, parsed, pog))) parsed = (await load()) ?? parsed;
  const swept = (await step('sweep', pog, () => sweep(ctx, id, parsed, pog))) ?? [];
  if (swept.includes('won')) parsed = (await load()) ?? parsed;
  // Rows saved in this run were just tried: they wait for the next tick.
  const due = parsed.due.filter((row) => !ctx.savedDue.has(String(row.key)));
  if (due.length) await step('deliver', pog, () => deliverDue(ctx, id, due, pog));
  await step('points', pog, () => healPoints(ctx, id, parsed));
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
