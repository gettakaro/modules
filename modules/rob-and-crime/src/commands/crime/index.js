import { data, takaro, TakaroUserError } from '@takaro/helpers';
import {
  loadContext,
  loadState,
  updateState,
  msLeft,
  formatDuration,
  money,
  randomInt,
  chance,
  pick,
  fill,
  freshPog,
  payPlayer,
  findJailInstallation,
  isJailed,
  sendToJail,
  takeGate,
  releaseGate,
  CRIME_GATE_KEY,
} from './crime-helpers.js';

const DEFAULT_WIN = 'You pulled off a small job and got away with {amount}.';
const DEFAULT_FAIL = 'You got caught and paid a fine of {amount}.';

async function main() {
  const { pog, player, module: mod } = data;
  const cfg = mod.userConfig;
  const { currencyName } = await loadContext();
  const now = Date.now();

  // Anyone the jail module holds (also when staff jailed them) cannot do crimes.
  const jail = await findJailInstallation();
  if (await isJailed(jail, pog.playerId)) {
    throw new TakaroUserError('You are in jail. No crimes until you are released.');
  }

  const { state } = await loadState(pog.playerId, player.name);
  const wait = msLeft(state.crimeReadyAt, now);
  if (wait > 0) {
    throw new TakaroUserError(`Lie low for a while. You can do a crime again in ${formatDuration(wait)}.`);
  }

  // The wallet must cover the biggest possible fine, so moving money to a bank first does not make crime risk-free.
  const maxFine = Math.max(cfg.crimeFineMin, cfg.crimeFineMax);
  const wallet = (await freshPog(pog.playerId)).currency ?? 0;
  const tooPoor = `You need at least ${money(maxFine, currencyName)} in your wallet to cover a possible fine. You have ${money(wallet, currencyName)}.`;
  if (wallet < maxFine) throw new TakaroUserError(tooPoor);

  // The atomic gate is the real cooldown: of two commands sent at once only one passes.
  const cooldownMs = cfg.crimeCooldownMinutes * 60000;
  const gate = cooldownMs > 0 ? await takeGate(CRIME_GATE_KEY, pog.playerId, cooldownMs) : null;
  if (cooldownMs > 0 && !gate) throw new TakaroUserError('Lie low for a while. Your last crime was just now.');

  // Hold the max fine before the roll. A check alone is not enough: the wallet could be emptied
  // (e.g. into a bank) while this command runs, and a failed crime would then cost nothing.
  try {
    if (maxFine > 0) {
      await takaro.playerOnGameserver.playerOnGameServerControllerDeductCurrency(data.gameServerId, pog.playerId, {
        currency: maxFine,
      });
    }
  } catch (err) {
    console.log(`rob-and-crime: could not hold the fine: ${err?.message ?? err}`);
    await releaseGate(gate);
    throw new TakaroUserError(tooPoor);
  }

  await updateState(pog.playerId, player.name, (s) => {
    s.crimeReadyAt = new Date(now + cooldownMs).toISOString();
    s.crimes += 1;
  });

  if (!chance(cfg.crimeFailChancePercent)) {
    const reward = randomInt(cfg.crimeRewardMin, cfg.crimeRewardMax);
    const paid = await payPlayer(pog.playerId, reward + maxFine, `crime reward ${reward} + held fine ${maxFine}`);
    await updateState(pog.playerId, player.name, (s) => {
      s.crimesWon += 1;
      s.crimeEarned += reward;
    });
    await pog.pm(fill(pick(cfg.crimeWinTexts, DEFAULT_WIN), { amount: money(reward, currencyName), player: player.name }));
    if (!paid) await pog.pm('Paying you failed. Please tell an admin.');
  } else {
    const fine = randomInt(cfg.crimeFineMin, cfg.crimeFineMax);
    const paid = await payPlayer(pog.playerId, maxFine - fine, `held fine ${maxFine} minus fine ${fine}`);
    await updateState(pog.playerId, player.name, (s) => {
      s.crimeFines += fine;
    });
    await pog.pm(fill(pick(cfg.crimeFailTexts, DEFAULT_FAIL), { amount: money(fine, currencyName), player: player.name }));
    if (!paid) await pog.pm('Returning the rest of your held fine failed. Please tell an admin.');
    if (jail && cfg.crimeJailMinutes > 0) {
      const result = await sendToJail(jail, pog, player.name, cfg.crimeJailMinutes, 'Caught doing a crime');
      if (result === 'jailed') {
        await pog.pm(`The guards take you to jail for ${formatDuration(cfg.crimeJailMinutes * 60000)}.`);
      } else {
        console.log(`rob-and-crime: crime jail skipped (${result})`);
      }
    }
  }

  if (cfg.crimeCooldownMinutes > 0) {
    await pog.pm(`Next crime in ${formatDuration(cfg.crimeCooldownMinutes * 60000)}.`);
  }
}

await main();
