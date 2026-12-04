import { data, TakaroUserError } from '@takaro/helpers';
import { PERMS, KEYS, ctx, hasPerm, textContext, getVar, rowsWithPrefix, describeCritter, sellValueOf, playerName, pmLines } from './critter-helpers.js';

async function main() {
  const { player, pog } = data;
  const { config } = ctx();
  if (!hasPerm(pog, PERMS.play)) throw new TakaroUserError('You are not allowed to see the critter leaderboard.');

  const { currency } = await textContext();
  const rows = await rowsWithPrefix(KEYS.countPrefix);
  const { value: dex } = await getVar(KEYS.dex);
  const valueCache = new Map();
  const players = new Map();
  for (const row of rows) {
    const n = Math.floor(Number(row.value));
    if (!row.playerId || !Number.isFinite(n) || n <= 0) continue;
    const key = row.key.slice(KEYS.countPrefix.length);
    if (!valueCache.has(key)) {
      const c = await describeCritter(config, key, dex ?? {});
      valueCache.set(key, c.rarity ? sellValueOf(config, c.rarity) : 0);
    }
    const p = players.get(row.playerId) ?? { playerId: row.playerId, value: 0, unique: 0, total: 0 };
    p.value += n * valueCache.get(key);
    p.unique += 1;
    p.total += n;
    players.set(row.playerId, p);
  }

  const byUnique = config.leaderboardMode === 'unique';
  const ranked = [...players.values()].sort((a, b) =>
    byUnique ? b.unique - a.unique || b.value - a.value : b.value - a.value || b.unique - a.unique,
  );
  if (ranked.length === 0) {
    await pmLines(pog, ['Nobody has caught a critter yet. Be the first!']);
    return;
  }

  const size = Math.min(20, Math.max(1, Math.floor(Number(config.leaderboardSize) || 5)));
  const title = byUnique ? 'Top critter collectors (most kinds):' : 'Top critter collectors (collection value):';
  const lines = [title];
  for (let i = 0; i < Math.min(size, ranked.length); i++) {
    const p = ranked[i];
    const name = p.playerId === player.id ? player.name : await playerName(p.playerId);
    const score = byUnique ? `${p.unique} kinds (${p.value} ${currency})` : `${p.value} ${currency} (${p.unique} kinds)`;
    lines.push(`${i + 1}. ${name}: ${score}`);
  }
  const mine = ranked.findIndex((p) => p.playerId === player.id);
  if (mine >= size) lines.push(`You are #${mine + 1}.`);
  await pmLines(pog, lines);
}

await main();
