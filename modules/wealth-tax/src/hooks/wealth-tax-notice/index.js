import { data } from '@takaro/helpers';
import { loadContext, findNotice, clearNotice, fmt, destinationText } from './wealth-tax-helpers.js';

async function main() {
  const { player, pog } = data;
  if (!player || !pog) return;
  const notice = await findNotice(player.id);
  if (!notice) return;
  if (notice.amount > 0) {
    const ctx = await loadContext();
    // Told first, removed after: a failed PM keeps the notice for the next join.
    await pog.pm(
      `While you were away the weekly wealth tax took ${fmt(notice.amount)} ${ctx.currency}. ${destinationText(notice.destination)} Type ${ctx.prefix}wealthtax for details.`,
    );
  }
  await clearNotice(notice);
}

await main();
