import { takaro } from '@takaro/helpers';

export const FUND_TOTAL_KEY = 'fund_total';
// Internally called 'cycle' in storage keys; displayed as 'Round' to players.
export const FUND_CYCLE_KEY = 'fund_cycle';
export const FUND_LAST_COMPLETION_KEY = 'fund_last_completion';

/**
 * Generic variable read helper. Returns the variable record or null if not found.
 */
export async function getFundVariable(gameServerId, moduleId, key) {
  const res = await takaro.variable.variableControllerSearch({
    filters: {
      key: [key],
      gameServerId: [gameServerId],
      moduleId: [moduleId],
    },
  });
  return res.data.data.length > 0 ? res.data.data[0] : null;
}

/**
 * Generic variable write helper. Creates if not existing, updates if existing.
 */
export async function setFundVariable(gameServerId, moduleId, key, value) {
  const existing = await getFundVariable(gameServerId, moduleId, key);
  const serialized = JSON.stringify(value);
  if (existing) {
    await takaro.variable.variableControllerUpdate(existing.id, { value: serialized });
  } else {
    await takaro.variable.variableControllerCreate({
      key,
      value: serialized,
      gameServerId,
      moduleId,
    });
  }
}

/**
 * Get the current fund total (numeric integer). Returns 0 if not set or if data is corrupt.
 */
export async function getFundTotal(gameServerId, moduleId) {
  const variable = await getFundVariable(gameServerId, moduleId, FUND_TOTAL_KEY);
  if (!variable) return 0;
  try {
    const val = Math.floor(JSON.parse(variable.value));
    if (val < 0) console.error(`fund-helpers: the pot is ${val} (a claim is being put back, or one was lost)`);
    return isNaN(val) ? 0 : Math.max(0, val);
  } catch (err) {
    console.error(`fund-helpers: getFundTotal failed to parse stored value, resetting to 0. Error: ${err}`);
    return 0;
  }
}

/**
 * Set the fund total. Coerces non-numeric or NaN values to 0.
 */
export async function setFundTotal(gameServerId, moduleId, total) {
  if (typeof total !== 'number' || isNaN(total)) total = 0;
  await setFundVariable(gameServerId, moduleId, FUND_TOTAL_KEY, total);
}

/**
 * Get the current fund cycle count (number of completions). Returns 0 if not set or if data is corrupt.
 */
export async function getFundCycle(gameServerId, moduleId) {
  const variable = await getFundVariable(gameServerId, moduleId, FUND_CYCLE_KEY);
  if (!variable) return 0;
  try {
    const val = Math.floor(JSON.parse(variable.value));
    return isNaN(val) ? 0 : val;
  } catch (err) {
    console.error(`fund-helpers: getFundCycle failed to parse stored value, resetting to 0. Error: ${err}`);
    return 0;
  }
}

/**
 * Record completion metadata (cycle number, timestamp, triggering player name).
 */
export async function recordCompletion(gameServerId, moduleId, cycle, triggerPlayer) {
  const completion = {
    cycle,
    // ISO date only (YYYY-MM-DD) — avoids locale-dependent formatting and excessive precision
    completedAt: new Date().toISOString().split('T')[0],
    triggerPlayer,
  };
  await setFundVariable(gameServerId, moduleId, FUND_LAST_COMPLETION_KEY, completion);
}

export function httpStatus(err) {
  const status = err && (err.status ?? (err.response && err.response.status));
  if (status) return Number(status);
  const match = /status code (\d{3})/.exec(String(err && err.message));
  return match ? Number(match[1]) : null;
}

/**
 * Atomically adds `amount` to a whole-number variable and returns the new value. Parallel adds are never
 * lost, also not the ones other modules make (wealth-tax pays into fund_total this way). A stored value
 * that is not a whole number (old 1.0.0 data, hand edits) is rewritten as one with a compare-and-set on
 * the row's version, so a parallel add is never overwritten; then the add is tried again.
 */
async function addToVariable(gameServerId, moduleId, key, amount) {
  const add = async () => {
    const res = await takaro.variable.variableControllerIncrement({ key, amount, gameServerId, moduleId });
    return Number(res.data.data.value);
  };
  try {
    return await add();
  } catch (err) {
    if (httpStatus(err) !== 400) throw err;
    try {
      await repairVariable(gameServerId, moduleId, key, err);
    } catch (repairErr) {
      // Nothing was added: the add was refused (400) and the repair failed before a new add.
      repairErr.notApplied = true;
      throw repairErr;
    }
    return await add();
  }
}

/** Rewrites a stored value that is not a whole number as one, with a compare-and-set on the row's version. */
async function repairVariable(gameServerId, moduleId, key, err) {
  {
    const variable = await getFundVariable(gameServerId, moduleId, key);
    // Only a stored value that is not a whole number is repaired; any other 400 is a real error.
    if (!variable || /^\s*[+-]?\d+\s*$/.test(variable.value)) throw err;
    let current = 0;
    try {
      current = Math.floor(JSON.parse(variable.value));
    } catch {
      current = 0;
    }
    try {
      await takaro.variable.variableControllerUpdate(variable.id, {
        value: JSON.stringify(Number.isFinite(current) ? current : 0),
        version: variable.version,
      });
    } catch (updateErr) {
      // 409: another command repaired it first. Anything else is a real error.
      if (httpStatus(updateErr) !== 409) throw updateErr;
    }
  }
}

/** True when an error surely means nothing was added (a clear 4xx refusal, or a failed repair). */
export function surelyNotApplied(err) {
  const status = httpStatus(err);
  return Boolean(err && err.notApplied) || (status >= 400 && status < 500);
}

/** Adds to the pot atomically. Returns the new total. */
export async function addToFund(gameServerId, moduleId, amount) {
  return addToVariable(gameServerId, moduleId, FUND_TOTAL_KEY, amount);
}

/** The goal as a whole number (the config allows decimals; the atomic add only takes whole numbers). */
export function goalOf(config) {
  const goal = Math.floor(Number(config.fundThreshold));
  return Number.isFinite(goal) && goal > 0 ? goal : 0;
}

// At most this many rounds complete in one go (a big outside payment can fill several goals).
const MAX_ROUNDS_PER_CHECK = 10;

/** Puts a claim back, retrying, because a failed put-back would take a whole round out of the pot. */
async function putBack(gameServerId, moduleId, amount) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await addToFund(gameServerId, moduleId, amount);
    } catch (err) {
      if (!surelyNotApplied(err)) {
        // It may have landed: trying again could add it twice.
        console.error(`Fund: UNCLEAR whether ${amount} was put back into the pot; an admin should check fund_total. Error: ${err}`);
        return null;
      }
      console.error(`Fund: putting back ${amount} refused (attempt ${attempt}). Error: ${err}`);
    }
  }
  console.error(`Fund: LOST ${amount} from the pot: could not put back a claim. An admin must add it back to fund_total.`);
  return null;
}

/**
 * Completes every full round in the pot. Only claims when the pot holds a full round, and each claim is
 * atomic (take `goal` off the pot, keep it only when the pot stays at 0 or more), so two commands at once
 * never complete the same round twice. Returns the new round numbers (null when the counter failed).
 */
export async function claimCompletions(gameServerId, moduleId, goal, onRound = async () => {}) {
  const rounds = [];
  if (!(goal > 0)) return rounds;
  let total = await getFundTotal(gameServerId, moduleId);
  for (let i = 0; i < MAX_ROUNDS_PER_CHECK && total >= goal; i++) {
    let left;
    try {
      left = await addToFund(gameServerId, moduleId, -goal);
    } catch (err) {
      if (surelyNotApplied(err)) {
        console.error(`Fund: claim of a completed round refused. Error: ${err}`);
        break;
      }
      // Unclear: the claim may or may not have landed, and other commands move the pot at the same time,
      // so a re-read cannot tell. Never guess (a wrong guess pays a round twice): stop and leave it to an admin.
      console.error(`Fund: claim of ${goal} UNCLEAR; an admin should check fund_total and fund_cycle. Error: ${err}`);
      break;
    }
    if (left < 0) {
      // Another command took that round first: put it back, and go on if the pot is full again.
      const after = await putBack(gameServerId, moduleId, goal);
      if (after === null) break;
      total = after;
      continue;
    }
    total = left;
    let round = null;
    try {
      round = await addToVariable(gameServerId, moduleId, FUND_CYCLE_KEY, 1);
    } catch (err) {
      // The round is claimed: it still completes, only its number is unknown.
      console.error(`Fund: could not count round. Error: ${err}`);
    }
    rounds.push(round);
    // Effects right after each claim: a run that stops early loses at most one round's effects.
    try {
      await onRound(round);
    } catch (err) {
      console.error(`Fund completion: round effects failed. Error: ${err}`);
    }
  }
  return rounds;
}

/**
 * Completes every full round and runs its effects: history record, broadcast and completion commands.
 * Used by /fund and /fundstatus, so a pot filled from outside (wealth-tax) completes on the next command.
 * Never throws: money has already moved when this runs.
 */
export async function completeRounds(gameServerId, moduleId, config, triggerPlayer) {
  const goal = goalOf(config);
  const onRound = async (round) => {
    try {
      if (round !== null) await recordCompletion(gameServerId, moduleId, round, triggerPlayer);
    } catch (err) {
      console.error(`Fund completion: could not record round ${round}. Error: ${err}`);
    }
    const completionMsg = String(config.completionMessage).replace('{threshold}', String(goal));
    try {
      await takaro.gameserver.gameServerControllerSendMessage(gameServerId, { message: completionMsg, opts: {} });
    } catch (err) {
      console.error(`Fund completion: could not broadcast. Error: ${err}`);
    }
    // Best effort: a failed command is logged and does not block the round.
    for (const cmd of config.completionCommands || []) {
      try {
        await takaro.gameserver.gameServerControllerExecuteCommand(gameServerId, { command: cmd });
      } catch (cmdErr) {
        console.error(`Fund completion: failed to execute completion command "${cmd}". Error: ${cmdErr}`);
      }
    }
  };
  try {
    return await claimCompletions(gameServerId, moduleId, goal, onRound);
  } catch (err) {
    console.error(`Fund completion: check failed. Error: ${err}`);
    return [];
  }
}
