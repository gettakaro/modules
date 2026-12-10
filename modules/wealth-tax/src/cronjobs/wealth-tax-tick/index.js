import { loadContext, runTax, runWarnings } from './wealth-tax-helpers.js';

async function main() {
  // Takaro stops a run after 30 s; the run and the warnings measure their time budget from here.
  const startedMs = Date.now();
  const ctx = await loadContext();
  if (!ctx.economyOn) return;
  const now = new Date();
  const result = await runTax(ctx, now, startedMs);
  if (result !== 'not-due' && result !== 'done' && result !== 'off') console.log(`wealth-tax: tax run ${result}`);
  await runWarnings(ctx, now, startedMs);
}

await main();
