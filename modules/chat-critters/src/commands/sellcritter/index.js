import { data, takaro, TakaroUserError } from '@takaro/helpers';
import {
  KEYS,
  PERMS,
  ctx,
  hasPerm,
  getSetting,
  textContext,
  restOfLine,
  norm,
  increment,
  getVar,
  describeCritter,
  sellValueOf,
  sellBonusPercent,
  pmLines,
} from './critter-helpers.js';

const MAX_PAYOUT = 1000000000;

const aOrAn = (name) => `${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`;

async function main() {
  const { player, pog, gameServerId, arguments: args } = data;
  const { config } = ctx();

  if (!hasPerm(pog, PERMS.play)) throw new TakaroUserError('You are not allowed to sell critters.');
  if ((await getSetting('economyEnabled', 'false')) !== 'true') {
    throw new TakaroUserError('The economy is turned off on this server, so critters cannot be sold.');
  }

  const { prefix, currency } = await textContext();
  const key = norm(restOfLine(prefix, args?.name));
  if (!key) throw new TakaroUserError(`Usage: ${prefix}sellcritter <critter name>. See your critters with ${prefix}critters.`);

  const critter = await describeCritter(config, key);
  const countKey = `${KEYS.countPrefix}${key}`;
  const { value: owned } = await getVar(countKey, player.id);
  if (!(Number(owned) > 0)) {
    throw new TakaroUserError(`You do not have ${aOrAn(critter.name)}. See your critters with ${prefix}critters.`);
  }
  const base = critter.rarity ? sellValueOf(config, critter.rarity) : 0;
  const bonus = sellBonusPercent(pog);
  const payout = Math.min(MAX_PAYOUT, Math.floor((base * (100 + bonus)) / 100));
  if (!Number.isFinite(payout) || payout <= 0) {
    throw new TakaroUserError(`${critter.name} has no sell value on this server.`);
  }

  // Take the critter first, atomically. Two sells at once can never both take the last one.
  const taken = await increment(countKey, -1, { playerId: player.id });
  if (!(taken.value >= 0)) {
    await increment(countKey, 1, { playerId: player.id });
    throw new TakaroUserError(`You do not have ${aOrAn(critter.name)}. See your critters with ${prefix}critters.`);
  }

  // Then pay. If paying fails, give the critter back.
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(gameServerId, player.id, { currency: payout });
  } catch (err) {
    console.error(`chat-critters: paying ${payout} to ${player.id} failed, returning the critter: ${err?.message ?? err}`);
    await increment(countKey, 1, { playerId: player.id });
    throw new TakaroUserError('Selling failed, you keep your critter. Please try again later.');
  }

  const bonusText = bonus > 0 ? ` (incl. ${bonus}% bonus)` : '';
  await pmLines(pog, [`You sold ${aOrAn(critter.name)} for ${payout} ${currency}${bonusText}. You have ${taken.value} left.`]);
  console.log(`chat-critters: ${player.name} sold ${critter.name} for ${payout}`);
}

await main();
