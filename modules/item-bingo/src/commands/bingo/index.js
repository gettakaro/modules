import { data, TakaroUserError } from '@takaro/helpers';
import {
  readConfig,
  loadTexts,
  loadRound,
  loadLast,
  startRound,
  endRound,
  ensureCard,
  checkCard,
  completedLines,
  cardLines,
  claimPlace,
  claimFull,
  payPrize,
  retryPending,
  prizeIsEmpty,
  prizeText,
  winnersOf,
  leaderboard,
  requireManager,
  pmTo,
  consumeProblem,
  pauseAutoRounds,
  viewMarks,
  broadcast,
  formatDuration,
  clampInt,
  CARD_SIZE,
} from './bingo-helpers.js';

async function main() {
  const { pog, player } = data;
  const action = String(data.arguments.action ?? 'card').trim().toLowerCase();
  const cfg = readConfig();
  const texts = await loadTexts();
  const { prefix, currencyName } = texts;
  const pm = (msg) => pmTo(pog.gameId, msg);

  if (action === 'start') {
    requireManager(pog);
    const hours = clampInt(data.arguments.hours, 0, 2160, 0) || cfg.roundHours;
    const round = await startRound(cfg, hours);
    const first = round.prizes[0];
    const prizeLine = first && !prizeIsEmpty(first) ? ` First full line wins ${prizeText(first, currencyName)}.` : '';
    await broadcast(`Item bingo has started! Type ${prefix}bingo to see your card.${prizeLine} Ends in ${formatDuration(new Date(round.endsAt) - Date.now())}.`);
    await pm(`Round started with the ${round.listName} item list (${round.pool.length} items).`);
    return;
  }

  if (action === 'stop') {
    requireManager(pog);
    const round = await loadRound();
    if (!round || round.endedAt) {
      if (!cfg.autoRounds) throw new TakaroUserError('No bingo round is running.');
      await pauseAutoRounds();
      await pm(`No round is running. Automatic rounds are paused until you type ${prefix}bingo start.`);
      return;
    }
    // A round whose time is up ends as usual; staff stop only pauses what comes next.
    const ended = round.overdue ? await endRound(round, 'time is up') : await endRound(round, 'stopped by staff', Date.now(), true);
    if (!ended && !round.overdue) throw new TakaroUserError('That round has already ended.');
    if (cfg.autoRounds) {
      // Written again on its own: if this fails, staff get an error instead of a false "paused".
      await pauseAutoRounds();
      await pm(`Automatic rounds are paused until you type ${prefix}bingo start.`);
    }
    return;
  }

  if (action === 'winners') {
    const round = await loadRound();
    const last = round ? null : await loadLast();
    const id = round?.id ?? last?.id;
    if (!id) throw new TakaroUserError('No bingo round has been played yet.');
    const { lines, full } = await winnersOf(id, round ? (round.prizes ?? []).length : (last?.placesTotal ?? 0));
    const label = round?.active ? 'This round' : 'Last round';
    const places = lines.length ? lines.slice(0, 10).map((w) => `${w.place}. ${w.name}`).join(', ') : 'no full line yet';
    await pm(`${label}: ${places}.`);
    if (full.length) await pm(`Full card: ${full.slice(0, 10).map((w) => w.name).join(', ')}.`);
    return;
  }

  if (action === 'top') {
    const top = await leaderboard(5);
    if (!top.length) {
      await pm('Nobody has won a bingo prize yet.');
      return;
    }
    await pm(`Bingo wins: ${top.map((t, i) => `${i + 1}. ${t.name} (${t.wins})`).join(', ')}.`);
    return;
  }

  if (action !== 'card' && action !== 'check') {
    throw new TakaroUserError(`Use ${prefix}bingo, ${prefix}bingo check, ${prefix}bingo winners or ${prefix}bingo top.`);
  }

  let round = await loadRound();
  if (round?.overdue) {
    await endRound(round, 'time is up');
    round = null;
  }

  // Prizes that could not be paid earlier are retried whenever the player uses bingo.
  const paidLate = await retryPending(pog.playerId, currencyName);
  if (paidLate.length) await pm(`Your earlier bingo prize is paid: ${paidLate.join(', ')}.`);
  if (paidLate.stillOwed) await pm('Part of an earlier bingo prize still could not be given. Ask an admin if this keeps happening.');

  if (!round || !round.active) {
    throw new TakaroUserError(`No bingo round is running right now. Type ${prefix}bingo winners to see the last winners.`);
  }

  const cardRec = await ensureCard(round, pog.playerId);
  const need = round.need;
  const timeLeft = formatDuration(new Date(round.endsAt) - Date.now());

  if (action === 'card') {
    const marks = await viewMarks(round, pog.playerId, cardRec.card);
    for (const line of cardLines(cardRec.card, marks, need)) await pm(line);
    const count = marks.filter(Boolean).length;
    await pm(`${count}/${CARD_SIZE} marked. Get the items, then type ${prefix}bingo check. Ends in ${timeLeft}.`);
    return;
  }

  // check
  if (round.consume && consumeProblem(cfg, round.listName)) {
    throw new TakaroUserError(`${consumeProblem(cfg, round.listName)} Ask an admin to fix the bingo config.`);
  }
  const result = await checkCard(round, cfg, pog, player.name, cardRec);
  if (!result.known) {
    throw new TakaroUserError(
      'Bingo cannot read your inventory. This game may not report inventories to Takaro, or yours was not synced yet. Try again in a few minutes.',
    );
  }
  const { marks, newly, partial, failed, unsure, badName } = result;
  for (const line of cardLines(cardRec.card, marks, need)) await pm(line);
  const names = (idxs) => idxs.map((i) => cardRec.card.names[i]).join(', ');
  const count = marks.filter(Boolean).length;
  if (newly.length) await pm(`Marked: ${names(newly)}. ${count}/${CARD_SIZE} done.`);
  else await pm(`Nothing new to mark (${count}/${CARD_SIZE}). Inventories update every few minutes.`);
  if (failed.length) await pm(`Could not take ${names(failed)} from your inventory. Try again.`);
  if (partial.length) await pm(`Only part of ${names(partial)} was taken; it counts. Bring the rest and check again.`);
  if (badName) await pm('Your name cannot be used in the remove command. Ask an admin to use {gameId} in it.');
  if (unsure.length) await pm(`Could not confirm taking ${names(unsure)}. If the items are still there, check again in 15 minutes.`);

  const lines = completedLines(marks);
  let endsNow = false;
  // The round may have ended while this check ran (stop, time up, last place won by someone else).
  const still = lines.length || marks.every(Boolean) ? await loadRound() : round;
  if (!still || still.id !== round.id || !still.active) {
    await pm('This bingo round has just ended, so no prize for this check.');
    return;
  }
  if (lines.length) {
    let claim = null;
    try {
      claim = await claimPlace(round, pog.playerId, player.name);
    } catch (err) {
      console.error(`item-bingo: place claim failed for ${pog.playerId}: ${err?.message ?? err}`);
      await pm('Bingo! Your place could not be saved. Type bingo check again in a moment.');
    }
    if (claim) {
      if (claim.prize || claim.placesTotal === 0) {
        await broadcast(`BINGO! ${player.name} completed a line and takes place ${claim.place}.`);
        if (claim.prize && !prizeIsEmpty(claim.prize)) {
          const paid = await payPrize(round, pog.playerId, 'place', claim.prize, currencyName);
          if (paid.got.length) await pm(`Your prize: ${paid.got.join(', ')}.`);
          if (paid.pending) await pm(`Part of your prize could not be given now. Type ${prefix}bingo later to get it.`);
          if (paid.unsure) await pm('Part of your prize may not have arrived. Ask an admin.');
        }
      } else {
        await pm(`Bingo! You completed a line, but all ${claim.placesTotal} prizes are already won.`);
      }
      // Also past the last place: a round that missed its end (an error after the last place) ends now.
      endsNow = round.endWhenAllPlacesWon && claim.placesTotal > 0 && claim.place >= claim.placesTotal;
    }
  }

  try {
    await fullCard(round, count, texts);
  } finally {
    // Last: the player who takes the last place still gets their full-card bonus first.
    if (endsNow) await endRound(round, 'all prizes are won');
  }
}

async function fullCard(round, count, { prefix, currencyName }) {
  const { pog, player } = data;
  const pm = (msg) => pmTo(pog.gameId, msg);
  if (count === CARD_SIZE && (await claimFull(round, pog.playerId, player.name))) {
    await broadcast(`FULL CARD! ${player.name} marked all ${CARD_SIZE} bingo squares.`);
    const bonus = round.fullCardBonus;
    if (bonus && !prizeIsEmpty(bonus)) {
      const paid = await payPrize(round, pog.playerId, 'full', bonus, currencyName);
      if (paid.got.length) await pm(`Full card bonus: ${paid.got.join(', ')}.`);
      if (paid.pending) await pm(`Part of your bonus could not be given now. Type ${prefix}bingo later to get it.`);
      if (paid.unsure) await pm('Part of your bonus may not have arrived. Ask an admin.');
    }
  }
}

await main();
