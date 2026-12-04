import { data, TakaroUserError } from '@takaro/helpers';
import { PERMS, ctx, hasPerm, textContext, restOfLine, norm, getSpawn, spawnExpired, deleteRow, fullCatalog, pickCritter, startSpawn, pmLines } from './critter-helpers.js';

async function main() {
  const { pog, arguments: args } = data;
  const { config } = ctx();
  const nowMs = Date.now();
  if (!hasPerm(pog, PERMS.admin)) throw new TakaroUserError('You do not have permission to spawn critters.');

  const { prefix } = await textContext();
  const { row, spawn } = await getSpawn();
  if (spawn && !spawnExpired(spawn, nowMs)) {
    throw new TakaroUserError(`A wild ${spawn.name} is already out. Wait until it is caught or runs away.`);
  }
  if (row) await deleteRow(row);

  const typed = norm(restOfLine(prefix, args?.name));
  const wanted = typed === 'random' ? '' : typed;
  let critter;
  if (wanted) {
    critter = fullCatalog(config).get(wanted);
    if (!critter) throw new TakaroUserError('No critter with that name in the config.');
  } else {
    critter = pickCritter(config, nowMs);
    if (!critter) throw new TakaroUserError('No critters configured: add critters with a known rarity.');
  }
  await startSpawn(critter, nowMs);
  await pmLines(pog, [`Spawned a wild ${critter.name} (${critter.rarity}).`]);
}

await main();
