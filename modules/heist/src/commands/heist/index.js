import { data, TakaroUserError } from '@takaro/helpers';
import {
  loadContext,
  requirePlay,
  money,
  formatDuration,
  pick,
  successChance,
  joinableHeist,
  crewOf,
  crewNames,
  cooldownLeft,
  takeStartGate,
  startGateRow,
  takeMemberGate,
  takeSlot,
  releaseGate,
  chargeStake,
  payPlayer,
  addCrewRow,
  createHeistRow,
  broadcast,
  findJailInstallation,
  isJailed,
  normalizeConfig,
  oneLine,
} from './heist-helpers.js';

const MIN_MS = 60000;

async function main() {
  const { pog, player, module: mod } = data;
  const cfg = normalizeConfig(mod.userConfig);
  requirePlay(pog);
  const { prefix, currencyName } = await loadContext();
  const now = Date.now();

  // A heist is forming: show it instead of planning a second one.
  const forming = await joinableHeist(now);
  if (forming) {
    const crew = await crewOf(forming.id);
    throw new TakaroUserError(
      `A heist on ${oneLine(forming.target)} is forming (${crew.length} crew: ${crewNames(crew)}). Stake ${money(forming.stake, currencyName)}. Join with ${prefix}joinheist within ${formatDuration(new Date(forming.closesAt).getTime() - now)}.`,
    );
  }

  const minStake = Math.min(cfg.minStake, cfg.maxStake);
  const maxStake = Math.max(cfg.minStake, cfg.maxStake);
  const raw = Number(data.arguments.stake);
  const stake = raw === 0 || data.arguments.stake === undefined ? minStake : raw;
  if (!Number.isSafeInteger(stake) || stake < minStake || stake > maxStake) {
    throw new TakaroUserError(`The stake must be a whole number from ${money(minStake, currencyName)} to ${money(maxStake, currencyName)}.`);
  }

  const jail = await findJailInstallation();
  if (await isJailed(jail, pog.playerId)) throw new TakaroUserError('You are in jail. No heists until you are released.');

  const wait = await cooldownLeft(pog.playerId, now);
  if (wait > 0) throw new TakaroUserError(`Lie low for a while. You can do another heist in ${formatDuration(wait)}.`);

  const wallet = Number(pog.currency) || 0;
  if (wallet < stake) {
    throw new TakaroUserError(`You need ${money(stake, currencyName)} in your wallet for this stake. You have ${money(wallet, currencyName)}.`);
  }

  // Atomic gates first, money second. The start gate allows one heist at a time and holds the global cooldown.
  const startGate = await takeStartGate(cfg);
  if (!startGate) {
    const row = await startGateRow();
    const left = row?.expiresAt ? new Date(row.expiresAt).getTime() - now : 0;
    throw new TakaroUserError(
      left > 0 ? `The police are still on alert. The next heist can start in ${formatDuration(left)}.` : 'Another heist is being planned right now. Try again in a moment.',
    );
  }
  const memberGate = await takeMemberGate(pog.playerId, cfg);
  if (!memberGate) {
    await releaseGate(startGate);
    throw new TakaroUserError('You are already in a heist crew.');
  }

  if (!(await chargeStake(pog.playerId, stake))) {
    await releaseGate(memberGate);
    await releaseGate(startGate);
    throw new TakaroUserError(`You need ${money(stake, currencyName)} in your wallet for this stake.`);
  }

  const id = `${now.toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
  const target = oneLine(pick(cfg.targets, 'the bank'));
  const closesAt = new Date(now + cfg.joinWindowMinutes * MIN_MS).toISOString();
  let crewRow = null;
  try {
    const slot = await takeSlot(id, cfg);
    crewRow = await addCrewRow(id, pog.playerId, { name: player.name, gameId: pog.gameId, stake, slot, joinedAt: new Date(now).toISOString() });
    await createHeistRow(pog.playerId, {
      id,
      leaderId: pog.playerId,
      leaderName: player.name,
      stake,
      target,
      openedAt: new Date(now).toISOString(),
      closesAt,
      gateExpiresAt: startGate.expiresAt ?? null,
    });
  } catch (err) {
    console.log(`heist: could not plan the heist: ${err?.message ?? err}`);
    const refunded = await payPlayer(pog.playerId, stake, 'refund of a heist that could not start');
    await releaseGate(crewRow);
    await releaseGate(memberGate);
    await releaseGate(startGate);
    throw new TakaroUserError(refunded ? 'The heist could not be planned. Your stake is refunded.' : 'The heist could not be planned and the refund failed. Please tell an admin.');
  }

  const window = formatDuration(cfg.joinWindowMinutes * MIN_MS);
  await broadcast(`${player.name} is planning a heist on ${target}! Stake: ${money(stake, currencyName)}.`);
  await broadcast(
    `Type ${prefix}joinheist within ${window} to join. Need ${cfg.minCrew} crew, success chance starts at ${successChance(cfg, Math.max(1, cfg.minCrew))}% and grows with every extra member.`,
  );
  await pog.pm(`You paid ${money(stake, currencyName)}. The heist starts in ${window}.`);
}

await main();
