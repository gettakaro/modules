import { data, TakaroUserError } from '@takaro/helpers';
import { PERMS, KEYS, ctx, hasPerm, textContext, getVar, collectionOf, describeCritter, sellValueOf, chunk, pmLines } from './critter-helpers.js';

async function main() {
  const { player, pog } = data;
  const { config } = ctx();
  if (!hasPerm(pog, PERMS.play)) throw new TakaroUserError('You are not allowed to collect critters.');

  const { prefix, currency } = await textContext();
  const counts = await collectionOf(player.id);
  if (counts.size === 0) {
    await pmLines(pog, [`You have no critters yet. When a wild one appears, type ${prefix}catch <name>.`]);
    return;
  }

  const { value: dex } = await getVar(KEYS.dex);
  const entries = [];
  let total = 0;
  let worth = 0;
  for (const [key, n] of counts) {
    const c = await describeCritter(config, key, dex ?? {});
    entries.push({ name: c.name, rarity: c.rarity, n });
    total += n;
    worth += n * (c.rarity ? sellValueOf(config, c.rarity) : 0);
  }
  entries.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  const perLine = Math.max(1, Math.floor(Number(config.entriesPerLine) || 4));
  const lines = [
    `Your critters: ${counts.size} kinds, ${total} total, worth ${worth} ${currency}.`,
    ...chunk(entries.map((e) => `${e.name} x${e.n}${e.rarity ? ` (${e.rarity})` : ''}`), perLine),
  ];
  await pmLines(pog, lines);
}

await main();
