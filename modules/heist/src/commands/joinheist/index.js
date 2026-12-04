import { data, TakaroUserError } from '@takaro/helpers';
import {
  loadContext,
  requirePlay,
  money,
  formatDuration,
  successChance,
  joinableHeist,
  crewOf,
  crewNames,
  cooldownLeft,
  takeMemberGate,
  takeSlot,
  releaseGate,
  chargeStake,
  payPlayer,
  addCrewRow,
  isClosed,
  refundLateJoiner,
  broadcast,
  findJailInstallation,
  isJailed,
  normalizeConfig,
  oneLine,
} from './heist-helpers.js';

async function main() {
  const { pog, player, module: mod } = data;
  const cfg = normalizeConfig(mod.userConfig);
  requirePlay(pog);
  const { prefix, currencyName } = await loadContext();
  const now = Date.now();

  const heist = await joinableHeist(now);
  if (!heist) throw new TakaroUserError(`No heist is forming right now. Plan one with ${prefix}heist [stake].`);
  const stake = heist.stake;
  const target = oneLine(heist.target);

  const jail = await findJailInstallation();
  if (await isJailed(jail, pog.playerId)) throw new TakaroUserError('You are in jail. No heists until you are released.');

  const wait = await cooldownLeft(pog.playerId, now);
  if (wait > 0) throw new TakaroUserError(`Lie low for a while. You can do another heist in ${formatDuration(wait)}.`);

  const wallet = Number(pog.currency) || 0;
  if (wallet < stake) {
    throw new TakaroUserError(`This heist needs a stake of ${money(stake, currencyName)}. You have ${money(wallet, currencyName)}.`);
  }

  // Atomic gate first: of two joins sent at once only one passes, and nobody is in two crews.
  const memberGate = await takeMemberGate(pog.playerId, cfg);
  if (!memberGate) throw new TakaroUserError('You are already in a heist crew.');

  // A slot is never given back: a crew can end up a bit smaller than maxCrew, never bigger.
  const slot = await takeSlot(heist.id, cfg);
  if (slot > cfg.maxCrew) {
    await releaseGate(memberGate);
    throw new TakaroUserError(`The crew is full (${cfg.maxCrew} members).`);
  }

  if (!(await chargeStake(pog.playerId, stake))) {
    await releaseGate(memberGate);
    throw new TakaroUserError(`This heist needs a stake of ${money(stake, currencyName)} in your wallet.`);
  }

  const member = { name: player.name, gameId: pog.gameId, stake, slot, joinedAt: new Date(now).toISOString() };
  let row;
  try {
    row = await addCrewRow(heist.id, pog.playerId, member);
  } catch (err) {
    console.log(`heist: could not add ${player.name} to the crew: ${err?.message ?? err}`);
    const refunded = await payPlayer(pog.playerId, stake, `heist ${heist.id} join failed`);
    await releaseGate(memberGate);
    throw new TakaroUserError(refunded ? 'Joining failed. Your stake is refunded.' : 'Joining failed and the refund failed. Please tell an admin.');
  }

  // The heist may have closed while we joined. Then the resolver may not have seen us: refund ourselves,
  // unless the resolver already settled us (exactly one of us gets the settle claim).
  let closed = true;
  try {
    closed = await isClosed(heist.id);
  } catch (err) {
    // Unknown: act as if closed. The owner claim keeps the resolver and us from both settling.
    console.log(`heist: could not check if ${heist.id} closed: ${err?.message ?? err}`);
  }
  if (closed) {
    const late = await refundLateJoiner(heist, { ...member, row, playerId: pog.playerId }, cfg);
    if (late === 'refunded') throw new TakaroUserError('Too late: the heist just started without you. Your stake is refunded.');
    if (late === 'refund-failed') throw new TakaroUserError('Too late: the heist just started without you, and the refund failed. Please tell an admin.');
    await pog.pm(`You made it into the heist on ${target} at the last second.`);
    return;
  }

  const crew = await crewOf(heist.id);
  await pog.pm(`You joined the heist on ${target} and paid ${money(stake, currencyName)}.`);
  await broadcast(
    `${player.name} joins the heist on ${target}. Crew (${crew.length}): ${crewNames(crew)}. Success chance: ${successChance(cfg, crew.length)}%.`,
  );
}

await main();
