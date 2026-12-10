import { takaro, data, checkPermission } from '@takaro/helpers';

export const EXEMPT_PERMISSION = 'WEALTH_TAX_EXEMPT';
export const MANAGE_PERMISSION = 'WEALTH_TAX_MANAGE';

const MIN_MS = 60000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;
// A run that was missed (Takaro down) is still done this long after the tax moment.
const CATCH_UP_MS = 24 * HOUR_MS;
// Two runs closer than this are refused: moving the tax day must not tax anyone twice in a few days.
const MIN_GAP_MS = 6 * DAY_MS;
// Takaro stops a module run after 30 s: the lock outlives any run, and a run stops taking new players
// RUN_BUDGET_MS after the module started, so the player in progress and the summary still fit. The next tick goes on.
const RUN_LOCK_MS = 2 * MIN_MS;
const RUN_BUDGET_MS = 12 * 1000;
// In the last part of the catch-up window a run finishes the week even when some players failed.
const FINAL_MS = 30 * MIN_MS;
const GATE_TTL_MS = 15 * DAY_MS;
const WARN_TTL_MS = 8 * DAY_MS;
const NOTICE_TTL_MS = 30 * DAY_MS;
const PAGE_SIZE = 100;
const MAX_PAGES = 50;
const PREVIEW_LIMIT = 100;

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Variables of this module.
const RUN_LOCK_KEY = 'wt_run_lock'; // server: one run at a time
const SCHEDULE_KEY = 'wt_schedule'; // server: { week, moment } of the latest run that started
const LAST_RUN_KEY = 'wt_last_run'; // server: summary of the latest finished run
const OWED_KEY = 'wt_fund_owed'; // server: tax taken but not yet in the community fund (integer)
const NOTICE_KEY = 'wt_notice'; // player: { amount, destination } to tell on the next join
const taxedKey = (week) => `wt_taxed:${week}`; // player: atomic gate, taxed at most once per week
const warnedKey = (week) => `wt_warned:${week}`; // player: warned at most once per week
const doneKey = (week) => `wt_done:${week}`; // server: the week's run finished
// server: a tick saw this tax moment coming. Only an armed moment is collected, so installing the module,
// raising the rate from 0 or moving the tax day never taxes anyone by surprise (without the warning first).
const armedKey = (moment) => `wt_armed:${moment.toISOString()}`;
const sumKey = (week) => `wt_sum:${week}`; // server: total taken this week (integer)
const countKey = (week) => `wt_count:${week}`; // server: players taxed this week (integer)
const unclearKey = (week) => `wt_unclear:${week}`; // server: deductions with an unclear result this week

// The registry community-fund module keeps its pot here (integer as JSON, no player scope).
const FUND_TOTAL_KEY = 'fund_total';

// ---- config ----------------------------------------------------------------------------------

function wholeNumber(value, fallback, min, max) {
  const n = Math.floor(Number(value ?? fallback));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Config with every number clamped. The rate is kept in hundredths of a percent, so the math stays whole. */
export function readConfig(cfg = {}) {
  const rate = Number(cfg.ratePercent ?? 2);
  const day = DAYS.indexOf(cfg.taxDay);
  return {
    threshold: wholeNumber(cfg.threshold, 10000, 0, 1e12),
    rateBp: Number.isFinite(rate) ? Math.min(5000, Math.max(0, Math.round(rate * 100))) : 0,
    cap: wholeNumber(cfg.maxTaxPerPlayer, 5000, 0, 1e12),
    day: day >= 0 ? day : 0,
    hour: wholeNumber(cfg.taxHourUtc, 18, 0, 23),
    destination: cfg.destination === 'communityFund' ? 'communityFund' : 'burn',
    activeDays: wholeNumber(cfg.activeWithinDays, 30, 0, 36500),
    warnHours: wholeNumber(cfg.warnHoursBefore, 24, 0, 72),
    announce: cfg.announceRun ?? true,
  };
}

/** The tax on a balance: rate of the part above the threshold, rounded down, capped, never below the threshold. */
export function taxFor(balance, c) {
  const bal = Math.floor(Number(balance));
  if (!Number.isFinite(bal) || bal <= c.threshold) return 0;
  const excess = Math.min(bal - c.threshold, 1e11);
  let tax = Math.floor((excess * c.rateBp) / 10000);
  if (c.cap > 0) tax = Math.min(tax, c.cap);
  return Math.max(0, Math.min(tax, bal - c.threshold));
}

export function rateText(c) {
  return String(c.rateBp / 100);
}

// ---- time ------------------------------------------------------------------------------------

/** The latest tax moment at or before `now`. */
export function lastMoment(now, c) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), c.hour));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - c.day + 7) % 7));
  if (d.getTime() > now.getTime()) d.setUTCDate(d.getUTCDate() - 7);
  return d;
}

export function nextMoment(now, c) {
  return new Date(lastMoment(now, c).getTime() + 7 * DAY_MS);
}

/** ISO week of a date, e.g. 2026-W50. One tax per player per ISO week. */
export function isoWeek(date) {
  const t = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((t.getTime() - yearStart) / DAY_MS + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function formatDuration(ms) {
  const totalMinutes = Math.max(0, Math.floor(ms / MIN_MS));
  const d = Math.floor(totalMinutes / 1440);
  const h = Math.floor((totalMinutes % 1440) / 60);
  const m = totalMinutes % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatMoment(date) {
  return `${DAYS[date.getUTCDay()].slice(0, 3)} ${date.toISOString().slice(0, 10)} ${String(date.getUTCHours()).padStart(2, '0')}:00 UTC`;
}

export function fmt(n) {
  return String(Math.floor(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// ---- settings --------------------------------------------------------------------------------

async function getSetting(key, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, data.gameServerId);
    return res.data.data.value ?? fallback;
  } catch (err) {
    console.log(`wealth-tax: could not read setting ${key}: ${err?.message ?? err}`);
    return fallback;
  }
}

export async function loadContext() {
  const [prefix, currency, economy] = await Promise.all([
    getSetting('commandPrefix', '/'),
    getSetting('currencyName', 'coins'),
    getSetting('economyEnabled', 'false'),
  ]);
  return {
    prefix,
    currency,
    economyOn: String(economy) === 'true',
    cfg: readConfig(data.module.userConfig ?? {}),
  };
}

// ---- variables -------------------------------------------------------------------------------

function scope(playerId) {
  const s = { gameServerId: data.gameServerId, moduleId: data.module.moduleId };
  if (playerId) s.playerId = playerId;
  return s;
}

function live(row, nowMs = Date.now()) {
  return Boolean(row) && (!row.expiresAt || new Date(row.expiresAt).getTime() > nowMs);
}

function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function findRow(key, playerId) {
  const filters = { key: [key], gameServerId: [data.gameServerId], moduleId: [data.module.moduleId] };
  if (playerId) filters.playerId = [playerId];
  const res = await takaro.variable.variableControllerSearch({ filters });
  return res.data.data.find((r) => live(r) && (playerId ? r.playerId === playerId : !r.playerId)) ?? null;
}

async function readInt(key) {
  const row = await findRow(key);
  const n = row ? Math.floor(Number(row.value)) : 0;
  return Number.isFinite(n) ? n : 0;
}

async function saveRow(key, playerId, value, ttlMs) {
  const row = await findRow(key, playerId);
  const serialized = JSON.stringify(value);
  const expiresAt = ttlMs ? new Date(Date.now() + ttlMs).toISOString() : undefined;
  if (row) {
    // An update without expiresAt would clear the row's expiry.
    await takaro.variable.variableControllerUpdate(row.id, expiresAt ? { value: serialized, expiresAt } : { value: serialized });
    return;
  }
  const input = { key, value: serialized, ...scope(playerId) };
  if (expiresAt) input.expiresAt = expiresAt;
  await takaro.variable.variableControllerCreate(input);
}

async function deleteRow(row) {
  if (!row) return;
  try {
    await takaro.variable.variableControllerDelete(row.id);
  } catch (err) {
    console.log(`wealth-tax: could not delete ${row.key}: ${err?.message ?? err}`);
  }
}

/** Atomic add. A row with a TTL keeps its first expiry. */
async function increment(key, amount, playerId, ttlMs) {
  const input = { key, amount, ...scope(playerId) };
  if (ttlMs) input.expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const res = await takaro.variable.variableControllerIncrement(input);
  return res.data.data;
}

/** Atomic gate: of several concurrent callers only the first sees 1 and gets the row. */
async function gate(key, playerId, ttlMs) {
  const row = await increment(key, 1, playerId, ttlMs);
  return Number(row.value) === 1 ? row : null;
}

function httpStatus(err) {
  const status = err && (err.status ?? (err.response && err.response.status));
  if (status) return Number(status);
  const match = /status code (\d{3})/.exec(String(err && err.message));
  return match ? Number(match[1]) : null;
}

// ---- messages --------------------------------------------------------------------------------

async function pmGameId(gameId, message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, {
      message,
      opts: { recipient: { gameId } },
    });
    return true;
  } catch (err) {
    console.log(`wealth-tax: could not PM ${gameId}: ${err?.message ?? err}`);
    return false;
  }
}

async function broadcast(message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, { message, opts: {} });
  } catch (err) {
    console.log(`wealth-tax: could not broadcast: ${err?.message ?? err}`);
  }
}

export function destinationText(destination) {
  return destination === 'communityFund' ? 'It went to the community fund.' : 'It was removed from the economy.';
}

// ---- community fund --------------------------------------------------------------------------

/**
 * The registry community-fund module on this game server: the installation, null when it is not
 * installed, or 'error' when the installations could not be listed. Registry installs can be renamed
 * `community-fund-<registryId>`, so match the name and check it has the fund-contribute command.
 */
export async function findCommunityFund() {
  try {
    for (let page = 0; page < 10; page++) {
      const res = await takaro.module.moduleInstallationsControllerGetInstalledModules({
        filters: { gameserverId: [data.gameServerId] },
        limit: PAGE_SIZE,
        page,
      });
      for (const inst of res.data.data) {
        const name = String(inst.module?.name ?? '');
        if (name !== 'community-fund' && !/^community-fund-[0-9a-f]{8}$/.test(name)) continue;
        const commands = inst.version?.commands ?? [];
        if (!commands.some((cmd) => cmd.name === 'fund-contribute')) continue;
        if (inst.systemConfig?.enabled === false) continue; // disabled: nobody can use the pot
        return inst;
      }
      if (res.data.data.length < PAGE_SIZE) break;
    }
    return null;
  } catch (err) {
    console.log(`wealth-tax: could not list installed modules: ${err?.message ?? err}`);
    return 'error';
  }
}

/**
 * Adds to the community-fund pot with an atomic increment. Note: community-fund's own /fund command
 * reads and rewrites the total, so a /fund at the very same moment can still overwrite this add.
 * Returns 'ok', 'refused' (4xx: surely not added) or 'unclear' (timeout, 5xx: may have been added).
 */
async function creditFund(fund, amount) {
  try {
    await takaro.variable.variableControllerIncrement({
      key: FUND_TOTAL_KEY,
      amount,
      gameServerId: data.gameServerId,
      moduleId: fund.moduleId,
    });
    return 'ok';
  } catch (err) {
    const status = httpStatus(err);
    const refused = status >= 400 && status < 500;
    console.log(`wealth-tax: ${refused ? 'could not add' : 'UNCLEAR whether it added'} ${amount} to the community fund: ${err?.message ?? err}`);
    return refused ? 'refused' : 'unclear';
  }
}

/** Money already taken that must still reach the fund. Only for a surely-failed add, so it is never paid twice. */
async function addOwed(amount) {
  try {
    await increment(OWED_KEY, amount);
  } catch (err) {
    console.log(`wealth-tax: LOST TRACK of ${amount} owed to the community fund: ${err?.message ?? err}`);
  }
}

export async function owedToFund() {
  return Math.max(0, await readInt(OWED_KEY));
}

/** Pays what is owed. Takes it off the debt first and checks the result, so two runs never pay the same debt. */
async function settleOwed(fund) {
  const owed = await owedToFund();
  if (owed <= 0) return;
  let left;
  try {
    left = Number((await increment(OWED_KEY, -owed)).value);
  } catch (err) {
    // The claim may have landed anyway: read the debt again to know.
    console.log(`wealth-tax: claim of the ${owed} owed to the community fund unclear: ${err?.message ?? err}`);
    try {
      left = (await readInt(OWED_KEY)) <= 0 ? 0 : null;
    } catch {
      left = null;
    }
    if (left === null) return; // still owed (or unknown): the next run tries again
  }
  if (left < 0) {
    // Another run paid (part of) it at the same time: put it back and leave it to that run.
    try {
      await increment(OWED_KEY, owed);
    } catch (err) {
      console.log(`wealth-tax: LOST TRACK of ${owed} owed to the community fund (put back failed): ${err?.message ?? err}`);
    }
    return;
  }
  const result = await creditFund(fund, owed);
  if (result === 'ok') console.log(`wealth-tax: paid ${owed} owed to the community fund`);
  else if (result === 'refused') await addOwed(owed);
}

// ---- players ---------------------------------------------------------------------------------

/** Every player on this server with more than the threshold, richest first. Read before anything changes. */
async function richPlayers(c, limit = Infinity) {
  const out = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
      filters: { gameServerId: [data.gameServerId] },
      sortBy: 'currency',
      sortDirection: 'desc',
      limit: PAGE_SIZE,
      page,
    });
    const rows = res.data.data;
    for (const pog of rows) {
      if (Number(pog.currency) <= c.threshold || out.length >= limit) return out;
      out.push(pog);
    }
    if (rows.length < PAGE_SIZE) return out;
  }
  console.log(`wealth-tax: more than ${MAX_PAGES * PAGE_SIZE} players above the threshold, only the richest are handled`);
  return out;
}

export function isActive(pog, c, nowMs) {
  if (c.activeDays === 0 || pog.online) return true;
  const seen = Date.parse(pog.lastSeen);
  return Number.isFinite(seen) && nowMs - seen <= c.activeDays * DAY_MS;
}

export function isExempt(pog) {
  return Boolean(checkPermission(pog, EXEMPT_PERMISSION));
}

async function getPog(playerId) {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(data.gameServerId, playerId);
  return res.data.data;
}

async function saveNotice(playerId, amount, destination) {
  try {
    const row = await findRow(NOTICE_KEY, playerId);
    const prev = row ? parseJson(row.value) : null;
    const total = amount + (prev && Number.isSafeInteger(prev.amount) ? prev.amount : 0);
    try {
      await saveRow(NOTICE_KEY, playerId, { amount: total, destination }, NOTICE_TTL_MS);
    } catch (err) {
      if (httpStatus(err) !== 404) throw err;
      // The join hook took the old notice in between: start a new one with this tax only.
      await saveRow(NOTICE_KEY, playerId, { amount, destination }, NOTICE_TTL_MS);
    }
  } catch (err) {
    console.log(`wealth-tax: could not save the tax notice of ${playerId}: ${err?.message ?? err}`);
  }
}

/** The tax notice of a player who was offline during the run: { row, amount, destination } or null. */
export async function findNotice(playerId) {
  const row = await findRow(NOTICE_KEY, playerId);
  if (!row) return null;
  const notice = parseJson(row.value);
  return { row, ...(notice && Number.isSafeInteger(notice.amount) && notice.amount > 0 ? notice : { amount: 0 }) };
}

/** Removes a notice after it was told. */
export async function clearNotice(notice) {
  await deleteRow(notice.row);
}

/** Players that hold a row with this key (taxed or warned this week), read in one go so they cost no request each. */
async function playersWithRow(key) {
  const ids = new Set();
  const filters = { key: [key], gameServerId: [data.gameServerId], moduleId: [data.module.moduleId] };
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await takaro.variable.variableControllerSearch({ filters, limit: PAGE_SIZE, page });
    for (const row of res.data.data) if (row.playerId && live(row)) ids.add(row.playerId);
    if (res.data.data.length < PAGE_SIZE) break;
  }
  return ids;
}

/**
 * Taxes one player for `week`. Order: fresh balance and exemption, then the atomic weekly gate, then the
 * deduction, and only after a deduction that surely happened the destination is credited.
 * Returns { status: 'taxed' | 'skip' | 'retry' | 'unclear', tax? }.
 */
async function taxPlayer(ctx, playerId, week, destination, fund) {
  const c = ctx.cfg;
  let pog;
  try {
    pog = await getPog(playerId);
  } catch (err) {
    if (httpStatus(err) === 404) return { status: 'skip' }; // the player record is gone
    throw err;
  }
  // The weekly gate also marks exempt players as handled, so later ticks skip them without a request.
  const g = await gate(taxedKey(week), playerId, GATE_TTL_MS);
  if (!g) return { status: 'skip' }; // already handled this week (or another run is on it)
  const tax = isExempt(pog) ? 0 : taxFor(pog.currency, c);
  if (tax < 1) {
    if (!isExempt(pog)) await deleteRow(g); // below the threshold now; may be above it at a later tick
    return { status: 'skip' };
  }

  let balance;
  try {
    const res = await takaro.playerOnGameserver.playerOnGameServerControllerDeductCurrency(data.gameServerId, playerId, {
      currency: tax,
      reason: 'Wealth tax',
    });
    balance = res?.data?.data?.currency;
  } catch (err) {
    const status = httpStatus(err);
    if (status >= 400 && status < 500) {
      // Clearly refused (the balance changed): nothing was taken, so open the gate for a later run.
      console.log(`wealth-tax: deduction of ${tax} from ${playerId} refused, retrying later: ${err?.message ?? err}`);
      await deleteRow(g);
      return { status: 'retry' };
    }
    // Unclear (timeout, 5xx): the money may be gone. Never try again this week, never credit anyone.
    console.log(`wealth-tax: deduction of ${tax} from ${playerId} unclear, not retried and not credited: ${err?.message ?? err}`);
    try {
      await increment(unclearKey(week), 1, null, GATE_TTL_MS);
    } catch (countErr) {
      console.log(`wealth-tax: could not count the unclear deduction: ${countErr?.message ?? countErr}`);
    }
    return { status: 'unclear' };
  }

  // The player spent money between the read and the deduction: give back what went below the threshold.
  let after = Number.isFinite(Number(balance)) ? Number(balance) : Number(pog.currency) - tax;
  let taken = tax;
  if (after < c.threshold) {
    const back = Math.min(tax, c.threshold - after);
    try {
      await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(data.gameServerId, playerId, {
        currency: back,
        reason: 'Wealth tax: never below the tax-free amount',
      });
      taken -= back;
      after += back;
    } catch (err) {
      console.log(`wealth-tax: could not give ${back} back to ${playerId} (balance went below the threshold): ${err?.message ?? err}`);
    }
  }

  // Credit right after the deduction: the shortest gap if the run is cut off.
  if (destination === 'communityFund' && taken > 0) {
    const result = fund && fund !== 'error' ? await creditFund(fund, taken) : 'refused';
    if (result === 'refused') await addOwed(taken);
  }

  try {
    if (taken > 0) {
      await increment(sumKey(week), taken, null, GATE_TTL_MS);
      await increment(countKey(week), 1, null, GATE_TTL_MS);
    }
  } catch (err) {
    console.log(`wealth-tax: could not count the tax of ${playerId}: ${err?.message ?? err}`);
  }

  if (taken <= 0) return { status: 'taxed', tax: 0 };
  const told =
    pog.online &&
    (await pmGameId(
      pog.gameId,
      `Wealth tax: ${fmt(taken)} ${ctx.currency} taken (${rateText(c)}% of your ${ctx.currency} above ${fmt(c.threshold)}). ${destinationText(destination)} You now have ${fmt(after)}.`,
    ));
  if (!told) await saveNotice(playerId, taken, destination);
  return { status: 'taxed', tax: taken };
}

/** Marks the next tax moment as seen coming (once). */
async function armNext(now, c) {
  const next = nextMoment(now, c);
  try {
    if (!(await findRow(armedKey(next)))) await increment(armedKey(next), 1, null, 7 * DAY_MS + CATCH_UP_MS + DAY_MS);
  } catch (err) {
    console.log(`wealth-tax: could not mark the next run: ${err?.message ?? err}`);
  }
}

/**
 * The next run the players should expect: the current moment while its run is still due (armed, not done,
 * within the catch-up window), else the next one.
 */
export async function upcomingRun(now, c) {
  const moment = lastMoment(now, c);
  if (c.rateBp > 0 && now.getTime() - moment.getTime() < CATCH_UP_MS) {
    const [done, armed] = await Promise.all([findRow(doneKey(isoWeek(moment))), findRow(armedKey(moment))]);
    if (!done && armed) return { moment, pending: true };
  }
  return { moment: nextMoment(now, c), pending: false };
}

/** Collects this week's tax when the tax moment passed less than a day ago. Safe to run every tick. */
export async function runTax(ctx, now, startedMs = Date.now()) {
  const c = ctx.cfg;
  if (c.rateBp <= 0) return 'off';
  await armNext(now, c);
  const moment = lastMoment(now, c);
  if (now.getTime() - moment.getTime() >= CATCH_UP_MS) return 'not-due';
  const week = isoWeek(moment);
  if (await findRow(doneKey(week))) return 'done';
  if (!(await findRow(armedKey(moment)))) return 'not-armed';

  const lock = await gate(RUN_LOCK_KEY, null, RUN_LOCK_MS);
  if (!lock) return 'locked';
  try {
    const schedule = parseJson((await findRow(SCHEDULE_KEY))?.value ?? 'null');
    if (schedule && schedule.week !== week) {
      const gap = moment.getTime() - Date.parse(schedule.moment);
      if (gap < MIN_GAP_MS) {
        console.log(`wealth-tax: the last run was ${schedule.week}, less than 6 days before this one; skipping ${week}`);
        return 'too-soon';
      }
    }
    if (!schedule || schedule.week !== week) await saveRow(SCHEDULE_KEY, null, { week, moment: moment.toISOString() });

    let fund = null;
    // Owed money is paid even after the destination was switched to burn: it was promised to the fund.
    if (c.destination === 'communityFund' || (await owedToFund()) > 0) {
      fund = await findCommunityFund();
      if (fund && fund !== 'error') await settleOwed(fund);
    }
    const fellBack = c.destination === 'communityFund' && fund === null;
    const destination = fellBack ? 'burn' : c.destination;
    if (fellBack) {
      console.log('wealth-tax: destination is communityFund but the community-fund module is not installed; this run burns the tax');
    }

    const nowMs = now.getTime();
    let retry = false;
    let notReached = 0;
    const taxed = await playersWithRow(taxedKey(week));
    const candidates = await richPlayers(c);
    // Sequential on purpose: the module sandbox caps concurrent requests, and money moves one player at a time.
    for (const cand of candidates) {
      if (taxed.has(cand.playerId)) continue;
      if (!isActive(cand, c, nowMs)) continue;
      if (taxFor(cand.currency, c) < 1) continue;
      if (Date.now() - startedMs > RUN_BUDGET_MS) {
        notReached++;
        continue;
      }
      try {
        const result = await taxPlayer(ctx, cand.playerId, week, destination, fund);
        if (result.status === 'retry') retry = true;
      } catch (err) {
        retry = true;
        console.log(`wealth-tax: could not tax ${cand.playerId}, will retry: ${err?.message ?? err}`);
      }
    }

    const final = nowMs - moment.getTime() >= CATCH_UP_MS - FINAL_MS;
    if (notReached > 0) console.log(`wealth-tax: time budget used, ${notReached} players left for the next tick`);
    if ((retry || notReached > 0) && !final) return 'partial';
    if (retry || notReached > 0) console.log(`wealth-tax: catch-up window ends, finishing ${week} with players left untaxed (see the lines above)`);
    const done = await gate(doneKey(week), null, GATE_TTL_MS);
    if (!done) return 'done';
    const safeInt = (key) => readInt(key).catch(() => 0);
    const [total, count, unclear] = await Promise.all([safeInt(sumKey(week)), safeInt(countKey(week)), safeInt(unclearKey(week))]);
    const summary = { week, moment: moment.toISOString(), finishedAt: now.toISOString(), total, count, destination, fellBack, unclear };
    try {
      await saveRow(LAST_RUN_KEY, null, summary);
    } catch (err) {
      console.log(`wealth-tax: could not save the run summary: ${err?.message ?? err}`);
    }
    console.log(`wealth-tax: ${week} done: ${total} from ${count} players, ${destination}${fellBack ? ' (fallback)' : ''}, unclear ${unclear}`);
    if (c.announce && count > 0) {
      await broadcast(
        `Weekly wealth tax: ${fmt(total)} ${ctx.currency} collected from ${count} ${count === 1 ? 'player' : 'players'}. ${destinationText(destination)}`,
      );
    }
    return 'finished';
  } finally {
    await deleteRow(lock);
  }
}

/** Warns online players who will be taxed, once per week, in the hours before the run. */
export async function runWarnings(ctx, now, startedMs = Date.now()) {
  const c = ctx.cfg;
  if (c.warnHours <= 0 || c.rateBp <= 0) return 0;
  const next = nextMoment(now, c);
  const left = next.getTime() - now.getTime();
  if (left > c.warnHours * HOUR_MS) return 0;
  const week = isoWeek(next);
  const schedule = parseJson((await findRow(SCHEDULE_KEY))?.value ?? 'null');
  if (schedule && schedule.week !== week && next.getTime() - Date.parse(schedule.moment) < MIN_GAP_MS) return 0; // that run will be skipped
  const done = await playersWithRow(warnedKey(week));
  let warned = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
      filters: { gameServerId: [data.gameServerId], online: [true] },
      limit: PAGE_SIZE,
      page,
    });
    const rows = res.data.data;
    for (const cand of rows) {
      if (done.has(cand.playerId) || taxFor(cand.currency, c) < 1) continue;
      if (Date.now() - startedMs > RUN_BUDGET_MS) return warned; // the next tick warns the rest
      try {
        const pog = await getPog(cand.playerId);
        if (isExempt(pog)) continue;
        const tax = taxFor(pog.currency, c);
        if (tax < 1) continue;
        const g = await gate(warnedKey(week), cand.playerId, WARN_TTL_MS);
        if (!g) continue;
        const sent = await pmGameId(
          pog.gameId,
          `Wealth tax in ${formatDuration(left)}: about ${fmt(tax)} ${ctx.currency} (${rateText(c)}% of your ${ctx.currency} above ${fmt(c.threshold)}). Type ${ctx.prefix}wealthtax for details.`,
        );
        if (sent) warned++;
        else await deleteRow(g); // try again next tick
      } catch (err) {
        console.log(`wealth-tax: could not warn ${cand.playerId}: ${err?.message ?? err}`);
      }
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return warned;
}

/** What a run would take right now. Checks the richest PREVIEW_LIMIT players one by one. */
export async function preview(ctx, now, startedMs = Date.now()) {
  const c = ctx.cfg;
  const candidates = (await richPlayers(c, PREVIEW_LIMIT + 1)).filter(
    (cand) => isActive(cand, c, now.getTime()) && taxFor(cand.currency, c) >= 1,
  );
  let truncated = candidates.length > PREVIEW_LIMIT;
  const list = candidates.slice(0, PREVIEW_LIMIT);
  let players = 0;
  let total = 0;
  // A few at a time: well under the sandbox's 16 parallel requests, and within the 30 s run limit.
  for (let i = 0; i < list.length; i += 8) {
    if (Date.now() - startedMs > RUN_BUDGET_MS) {
      truncated = true;
      break;
    }
    const pogs = await Promise.all(list.slice(i, i + 8).map((cand) => getPog(cand.playerId).catch(() => null)));
    for (const pog of pogs) {
      if (!pog || isExempt(pog)) continue;
      const tax = taxFor(pog.currency, c);
      if (tax < 1) continue;
      players++;
      total += tax;
    }
  }
  return { players, total, truncated };
}

export async function lastRun() {
  const row = await findRow(LAST_RUN_KEY);
  return row ? parseJson(row.value) : null;
}
