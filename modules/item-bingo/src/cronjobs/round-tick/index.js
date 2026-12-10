import { TakaroUserError } from '@takaro/helpers';
import { readConfig, loadTexts, loadRound, loadLast, startRound, endRound, broadcast, formatDuration } from './bingo-helpers.js';

const HOUR_MS = 3600000;

async function main() {
  const cfg = readConfig();
  const now = Date.now();
  const round = await loadRound(now);
  if (round?.overdue) await endRound(round, 'time is up', now);
  if (round?.active || !cfg.autoRounds) return;

  const last = await loadLast();
  // A staff stop pauses automatic rounds until staff start one.
  if (last?.stopped) return;
  if (last?.endedAt && now - new Date(last.endedAt).getTime() < cfg.breakHours * HOUR_MS) return;

  let started;
  try {
    started = await startRound(cfg, cfg.roundHours, now);
  } catch (err) {
    // Busy (another start) or already running: nothing to do. No items: the admin sees it in the logs.
    if (err instanceof TakaroUserError) {
      console.log(`item-bingo: no automatic round: ${err.message}`);
      return;
    }
    throw err;
  }
  const { prefix } = await loadTexts();
  await broadcast(`A new item bingo round has started! Type ${prefix}bingo to see your card. Ends in ${formatDuration(new Date(started.endsAt) - now)}.`);
}

await main();
