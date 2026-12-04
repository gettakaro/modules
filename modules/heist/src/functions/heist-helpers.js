import { takaro, data, checkPermission, TakaroUserError } from '@takaro/helpers';

// One row per open heist, scoped to its planner: { id, leaderId, leaderName, stake, target, openedAt, closesAt, outcome? }.
export const HEIST_KEY = 'heist_open';
// One row per crew member: { name, gameId, stake, joinedAt }.
export const crewKey = (id) => `heist_crew:${id}`;
// Atomic gates (variableControllerIncrement: of several concurrent callers only one sees 1).
const START_GATE_KEY = 'heist_start_gate'; // server: one heist at a time + global cooldown
const MEMBER_GATE_KEY = 'heist_member'; // player: in one crew at a time, never twice
const COOLDOWN_KEY = 'heist_cooldown'; // player: cooldown after a heist
const slotsKey = (id) => `heist_slots:${id}`; // server: crew size counter
const closedKey = (id) => `heist_closed:${id}`; // server: the heist stopped taking members
const runKey = (id) => `heist_run:${id}`; // server: one resolver at a time
const settleKey = (id) => `heist_settle:${id}`; // player: each member's money is settled exactly once
const profitKey = (day) => `heist_profit:${day}`; // player: profit today, for the daily cap

const MIN_MS = 60000;
const DAY_MS = 24 * 60 * MIN_MS;
const RUN_LOCK_MS = 2 * MIN_MS;
const PAGE_SIZE = 100;

export const PLAY_PERMISSION = 'HEIST_PLAY';
export const MANAGE_PERMISSION = 'HEIST_MANAGE';

// Jail module state we read and write (same keys as the registry `jail` module).
const JAIL_LOCATION_KEY = 'jail_location';
const JAIL_RECORD_KEY = 'jail_record';

// ---- settings + text -------------------------------------------------------------------------

export async function getSetting(key, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, data.gameServerId);
    return res.data.data.value ?? fallback;
  } catch (err) {
    console.log(`heist: could not read setting ${key}: ${err?.message ?? err}`);
    return fallback;
  }
}

/** Prefix + currency name, and a clear error when the economy is off. For commands. */
export async function loadContext() {
  const [prefix, currencyName, economyEnabled] = await Promise.all([
    getSetting('commandPrefix', '/'),
    getSetting('currencyName', 'coins'),
    getSetting('economyEnabled', 'false'),
  ]);
  if (String(economyEnabled) !== 'true') {
    throw new TakaroUserError('The economy is turned off on this server, so there are no heists here.');
  }
  return { prefix, currencyName };
}

export function requirePlay(pog) {
  if (!checkPermission(pog, PLAY_PERMISSION)) {
    throw new TakaroUserError('You do not have permission to take part in heists.');
  }
}

export function money(n, currencyName) {
  return `${Math.floor(Number(n) || 0).toLocaleString('en-US')} ${currencyName}`;
}

/** 90 min -> "1h 30m", 20 s -> "1m". */
export function formatDuration(ms) {
  const totalMinutes = Math.max(1, Math.ceil(ms / MIN_MS));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  return parts.join(' ');
}

export function pick(list, fallback) {
  const items = (Array.isArray(list) ? list : []).filter((s) => typeof s === 'string' && s.trim());
  if (!items.length) return fallback;
  return items[Math.floor(Math.random() * items.length)];
}

/** Fill {crew}, {target}, ... placeholders and keep it to one chat line. */
export function fill(template, values) {
  let out = String(template);
  for (const [k, v] of Object.entries(values)) out = out.split(`{${k}}`).join(String(v));
  return out.replace(/[\r\n]+/g, ' ').trim();
}

export function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Success chance in percent for a crew of `size`. */
export function successChance(cfg, size) {
  const extra = Math.max(0, size - cfg.minCrew);
  return Math.max(0, Math.min(cfg.maxSuccessPercent, cfg.baseSuccessPercent + extra * cfg.perMemberBonusPercent));
}

export function crewNames(crew) {
  return crew.map((m) => m.name).join(', ');
}

// ---- variables -------------------------------------------------------------------------------

function scope(playerId) {
  const s = { gameServerId: data.gameServerId, moduleId: data.module.moduleId };
  if (playerId) s.playerId = playerId;
  return s;
}

async function searchAll(key, playerId) {
  const filters = { key: [key], gameServerId: [data.gameServerId], moduleId: [data.module.moduleId] };
  if (playerId) filters.playerId = [playerId];
  const all = [];
  for (let page = 0; page < 100; page++) {
    const res = await takaro.variable.variableControllerSearch({ filters, limit: PAGE_SIZE, page });
    const rows = res.data.data;
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  return all;
}

function live(row, now = Date.now()) {
  return Boolean(row) && (!row.expiresAt || new Date(row.expiresAt).getTime() > now);
}

async function findOne(key, playerId) {
  const rows = await searchAll(key, playerId);
  return rows.find((r) => live(r)) ?? null;
}

async function deleteRow(row) {
  if (!row) return;
  try {
    await takaro.variable.variableControllerDelete(row.id);
  } catch (err) {
    console.log(`heist: could not delete ${row.key}: ${err?.message ?? err}`);
  }
}

/** Atomic gate. Returns the row when this caller is the first (value 1), otherwise null. */
async function takeGate(key, playerId, ttlMs, amount = 1) {
  const res = await takaro.variable.variableControllerIncrement({
    key,
    amount,
    expiresAt: new Date(Date.now() + Math.max(ttlMs, 1000)).toISOString(),
    ...scope(playerId),
  });
  return res.data.data;
}

async function gate(key, playerId, ttlMs) {
  const row = await takeGate(key, playerId, ttlMs);
  return Number(row.value) === 1 ? row : null;
}

export async function releaseGate(row) {
  await deleteRow(row);
}

// ---- heists + crew ---------------------------------------------------------------------------

export function heistOf(row) {
  const h = parseJson(row.value);
  return h && h.id ? { ...h, row } : null;
}

/** Every heist row, open or waiting to be resolved, oldest first. */
export async function allHeists() {
  const rows = await searchAll(HEIST_KEY);
  return rows
    .map(heistOf)
    .filter(Boolean)
    .sort((a, b) => (a.openedAt < b.openedAt ? -1 : 1));
}

/** The newest heist that still takes members, or null. */
export async function joinableHeist(now = Date.now()) {
  const open = (await allHeists()).filter((h) => !h.outcome && new Date(h.closesAt).getTime() > now);
  return open.length ? open[open.length - 1] : null;
}

/** Crew rows of a heist: [{ row, playerId, name, gameId, stake }], in join order. */
export async function crewOf(id) {
  const rows = await searchAll(crewKey(id));
  return rows
    .map((row) => ({ row, playerId: row.playerId, ...(parseJson(row.value) ?? {}) }))
    .filter((m) => m.playerId && Number.isSafeInteger(m.stake) && m.stake > 0)
    .sort((a, b) => (Number(a.slot) || 0) - (Number(b.slot) || 0) || (a.joinedAt < b.joinedAt ? -1 : a.joinedAt > b.joinedAt ? 1 : 0));
}

export async function cooldownLeft(playerId, now = Date.now()) {
  const row = await findOne(COOLDOWN_KEY, playerId);
  if (!row) return 0;
  const until = Number(row.value) || 0;
  return Math.max(0, until - now);
}

async function startCooldown(playerId, cfg) {
  const ms = cfg.playerCooldownMinutes * MIN_MS;
  if (ms <= 0) return;
  const until = Date.now() + ms;
  try {
    await deleteRow(await findOne(COOLDOWN_KEY, playerId));
    const expiresAt = new Date(until).toISOString();
    await takaro.variable.variableControllerCreate({ key: COOLDOWN_KEY, value: String(until), expiresAt, ...scope(playerId) });
  } catch (err) {
    console.log(`heist: could not save the cooldown of ${playerId}: ${err?.message ?? err}`);
  }
}

/** Global gate: one heist forming at a time, then the global cooldown. Returns the row or null. */
export async function takeStartGate(cfg) {
  return gate(START_GATE_KEY, null, (cfg.joinWindowMinutes + cfg.globalCooldownMinutes) * MIN_MS);
}

export async function startGateRow() {
  return findOne(START_GATE_KEY);
}

/** Member gate: a player is in at most one crew. Lives until the heist settles them (or a day passes). */
export async function takeMemberGate(playerId, cfg) {
  return gate(MEMBER_GATE_KEY, playerId, cfg.joinWindowMinutes * MIN_MS + DAY_MS);
}

/** Reserves a crew slot. Returns the slot number (1 = planner). */
export async function takeSlot(id, cfg) {
  const row = await takeGate(slotsKey(id), null, cfg.joinWindowMinutes * MIN_MS + DAY_MS);
  return Number(row.value);
}

export async function isClosed(id) {
  return Boolean(await findOne(closedKey(id)));
}

/** Takes a player's stake. Never takes money twice; false when they cannot pay. */
export async function chargeStake(playerId, stake) {
  if (!Number.isSafeInteger(stake) || stake <= 0) return false;
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerDeductCurrency(data.gameServerId, playerId, { currency: stake });
    return true;
  } catch (err) {
    console.log(`heist: could not take the stake of ${playerId}: ${err?.message ?? err}`);
    return false;
  }
}

/** Pays a player, trying twice. Never throws: false (and a log line for an admin) when both tries fail. */
export async function payPlayer(playerId, amount, why) {
  if (!Number.isSafeInteger(amount) || amount <= 0) return true;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(data.gameServerId, playerId, { currency: amount });
      return true;
    } catch (err) {
      console.error(`heist: paying ${amount} to ${playerId} (${why}) failed, try ${attempt + 1}: ${err?.message ?? err}`);
    }
  }
  console.error(`heist: NOT PAID, fix by hand: ${amount} to ${playerId} (${why})`);
  return false;
}

export async function addCrewRow(id, playerId, member) {
  const res = await takaro.variable.variableControllerCreate({
    key: crewKey(id),
    value: JSON.stringify(member),
    ...scope(playerId),
  });
  return res.data.data;
}

export async function createHeistRow(leaderId, heist) {
  const res = await takaro.variable.variableControllerCreate({
    key: HEIST_KEY,
    value: JSON.stringify(heist),
    ...scope(leaderId),
  });
  return res.data.data;
}

/** Claims the right to settle one member's money. True for exactly one caller. */
export async function claimSettle(id, playerId) {
  return Boolean(await gate(settleKey(id), playerId, DAY_MS));
}

/** After a member is settled: start their cooldown, then let them into a new crew. */
export async function finishMember(member, cfg, withCooldown = true) {
  if (withCooldown) await startCooldown(member.playerId, cfg);
  await deleteRow(member.row);
  await deleteRow(await findOne(MEMBER_GATE_KEY, member.playerId));
}

// ---- messages --------------------------------------------------------------------------------

export async function broadcast(message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, { message });
  } catch (err) {
    console.log(`heist: broadcast failed: ${err?.message ?? err}`);
  }
}

export async function pmTo(gameId, message) {
  if (!gameId) return;
  try {
    await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, { message, opts: { recipient: { gameId } } });
  } catch (err) {
    console.log(`heist: PM to ${gameId} failed: ${err?.message ?? err}`);
  }
}

// ---- resolving -------------------------------------------------------------------------------

/** UTC day, for the daily profit cap. */
function today(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * Adds `profit` to the player's profit today and returns how much of it fits under the daily cap.
 * The increment is atomic, so the cap holds even if two heists of one player settle at once.
 */
async function cappedProfit(playerId, profit, cfg) {
  if (profit <= 0) return 0;
  if (!cfg.dailyProfitCap) return profit;
  const row = await takeGate(profitKey(today()), playerId, 2 * DAY_MS, profit);
  const before = Number(row.value) - profit;
  return Math.max(0, Math.min(profit, cfg.dailyProfitCap - before));
}

/**
 * Settles one member for the heist outcome. Must only be called after claimSettle() returned true.
 * Returns a short result for the summary.
 */
async function settleMember(heist, member, outcome, cfg, ctx, jail) {
  const stake = member.stake;
  if (outcome === 'success') {
    const fullProfit = Math.floor(stake * cfg.payoutMultiplier) - stake;
    const profit = await cappedProfit(member.playerId, fullProfit, cfg);
    const paid = await payPlayer(member.playerId, stake + profit, `heist ${heist.id} payout`);
    if (!paid) {
      await pmTo(member.gameId, 'Heist: paying your share failed. Please tell an admin.');
    } else if (profit < fullProfit) {
      await pmTo(
        member.gameId,
        `Heist: your share is ${money(stake + profit, ctx.currencyName)}. You hit the daily heist profit cap of ${money(cfg.dailyProfitCap, ctx.currencyName)}.`,
      );
    } else {
      await pmTo(member.gameId, `Heist: your share is ${money(stake + profit, ctx.currencyName)} (stake ${money(stake, ctx.currencyName)} back plus ${money(profit, ctx.currencyName)}).`);
    }
    return;
  }
  if (outcome === 'fail') {
    await pmTo(member.gameId, `Heist: you lost your stake of ${money(stake, ctx.currencyName)}.`);
    if (jail && cfg.failJailMinutes > 0) {
      const pog = await freshPog(member.playerId);
      const result = pog ? await sendToJail(jail, pog, member.name, cfg.failJailMinutes, 'Caught in a failed heist') : 'no-player';
      if (result === 'jailed') await pmTo(member.gameId, `The police take you to jail for ${formatDuration(cfg.failJailMinutes * MIN_MS)}.`);
      else console.log(`heist: jail skipped for ${member.name} (${result})`);
    }
    return;
  }
  // cancelled: full refund
  const paid = await payPlayer(member.playerId, stake, `heist ${heist.id} refund`);
  await pmTo(
    member.gameId,
    paid ? `Heist: your stake of ${money(stake, ctx.currencyName)} is refunded.` : 'Heist: refunding your stake failed. Please tell an admin.',
  );
}

/**
 * A player whose crew row was written after the heist closed: refund them here if the resolver
 * did not settle them. Exactly one of the two gets the settle claim.
 */
export async function refundLateJoiner(heist, member, cfg) {
  if (!(await claimSettle(heist.id, member.playerId))) return 'resolver';
  const paid = await payPlayer(member.playerId, member.stake, `heist ${heist.id} late join refund`);
  await finishMember(member, cfg, false);
  return paid ? 'refunded' : 'refund-failed';
}

/**
 * Runs one heist: decides the outcome once (stored in the heist row), then settles every member exactly
 * once. Safe to run again or in parallel: the run lock lets one runner in, the closed marker stops new
 * members, the stored outcome never changes and each member's money moves behind a settle claim.
 * `forceCancel` (admin) calls it off unless an outcome was already decided.
 */
export async function resolveHeist(heist, cfg, ctx, { forceCancel = false } = {}) {
  const lock = await gate(runKey(heist.id), null, RUN_LOCK_MS);
  if (!lock) return { busy: true };
  try {
    // From now on joins are turned away (and refund themselves if they slipped in).
    await takeGate(closedKey(heist.id), null, DAY_MS);

    const fresh = (await allHeists()).find((h) => h.id === heist.id);
    if (!fresh) return { gone: true };
    const crew = await crewOf(heist.id);

    let outcome = fresh.outcome;
    let firstRun = false;
    if (!outcome) {
      firstRun = true;
      if (forceCancel) outcome = 'cancelled';
      else if (crew.length < cfg.minCrew) outcome = 'short';
      else outcome = Math.random() * 100 < successChance(cfg, crew.length) ? 'success' : 'fail';
      await takaro.variable.variableControllerUpdate(fresh.row.id, {
        value: JSON.stringify({ ...parseJson(fresh.row.value), outcome, crewSize: crew.length }),
      });
    }

    if (firstRun) {
      const names = crewNames(crew) || fresh.leaderName;
      const vars = { crew: names, target: fresh.target };
      if (outcome === 'success') {
        await broadcast(fill(pick(cfg.successTexts, 'The crew ({crew}) robbed {target}!'), vars));
        await broadcast(`Every member gets ${Math.floor(fresh.stake * cfg.payoutMultiplier)} ${ctx.currencyName} for a ${fresh.stake} stake.`);
      } else if (outcome === 'fail') {
        await broadcast(fill(pick(cfg.failTexts, 'The heist on {target} failed. {crew} lost their stakes.'), vars));
      } else if (outcome === 'short') {
        await broadcast(`The heist on ${fresh.target} is off: only ${crew.length} of ${cfg.minCrew} crew showed up. Every stake is refunded.`);
      } else {
        await broadcast(`Staff called off the heist on ${fresh.target}. Every stake is refunded.`);
      }
    }

    const settleAs = outcome === 'short' ? 'cancelled' : outcome;
    const jail = outcome === 'fail' && cfg.failJailMinutes > 0 ? await findJailInstallation() : null;
    for (const member of crew) {
      if (await claimSettle(heist.id, member.playerId)) {
        await settleMember(fresh, member, settleAs, cfg, ctx, jail);
      }
      // A called-off heist starts no cooldown: the crew can try again right away.
      await finishMember(member, cfg, settleAs !== 'cancelled');
    }

    await deleteRow(fresh.row);
    // A called-off heist frees the server for the next one, but only if no newer heist holds the gate.
    if (settleAs === 'cancelled') {
      const startGate = await startGateRow();
      if (startGate && fresh.gateExpiresAt && startGate.expiresAt === fresh.gateExpiresAt) await deleteRow(startGate);
    }
    return { outcome, crew: crew.length };
  } finally {
    await deleteRow(lock);
  }
}

// ---- players ---------------------------------------------------------------------------------

export async function freshPog(playerId) {
  try {
    return (await takaro.playerOnGameserver.playerOnGameServerControllerGetOne(data.gameServerId, playerId)).data.data;
  } catch {
    return null;
  }
}

// ---- optional jail integration (same as the registry rob-and-crime module) --------------------

/**
 * The registry `jail` module installed on this game server, or null. Registry installs can be
 * renamed `jail-<registryId>`, so match the name and check it has the jail-enforcer cron job.
 */
export async function findJailInstallation() {
  try {
    const res = await takaro.module.moduleInstallationsControllerGetInstalledModules({
      filters: { gameserverId: [data.gameServerId] },
      limit: 100,
    });
    for (const inst of res.data.data) {
      const name = String(inst.module?.name ?? '');
      if (name !== 'jail' && !/^jail-[0-9a-f]{8}$/.test(name)) continue;
      const crons = inst.version?.cronJobs ?? [];
      if (!crons.some((c) => c.name === 'jail-enforcer')) continue;
      return inst;
    }
  } catch (err) {
    console.log(`heist: could not list installed modules: ${err?.message ?? err}`);
  }
  return null;
}

async function jailVariable(jail, key, playerId) {
  const filters = { key: [key], gameServerId: [data.gameServerId], moduleId: [jail.moduleId] };
  if (playerId) filters.playerId = [playerId];
  const res = await takaro.variable.variableControllerSearch({ filters });
  return res.data.data[0] ?? null;
}

/** True when the jail module has this player in jail right now. */
export async function isJailed(jail, playerId) {
  if (!jail) return false;
  const row = await jailVariable(jail, JAIL_RECORD_KEY, playerId);
  if (!row) return false;
  const record = parseJson(row.value);
  return Boolean(record) && record.status === 'jailed' && (record.until === null || new Date(record.until).getTime() > Date.now());
}

/**
 * Puts a player in the jail module's jail for `minutes` by writing the record the jail module writes;
 * its every-minute cron job teleports them in and releases them. Never throws.
 * Returns 'jailed' | 'no-jail-module' | 'no-jail-spot' | 'already-jailed' | 'error'.
 */
export async function sendToJail(jail, pog, name, minutes, reason) {
  if (!jail) return 'no-jail-module';
  try {
    const locRow = await jailVariable(jail, JAIL_LOCATION_KEY);
    if (!locRow) return 'no-jail-spot';
    const existingRow = await jailVariable(jail, JAIL_RECORD_KEY, pog.playerId);
    const existing = existingRow ? parseJson(existingRow.value) : null;
    if (existing && existing.status === 'jailed') return 'already-jailed';

    const now = new Date();
    const hasPos = typeof pog.positionX === 'number' && typeof pog.positionZ === 'number';
    const roleId = jail.userConfig?.jailedRoleId ?? null;
    const record = {
      status: 'jailed',
      name,
      reason,
      by: 'heist',
      startedAt: now.toISOString(),
      until: new Date(now.getTime() + minutes * MIN_MS).toISOString(),
      returnTo:
        existing?.returnTo ??
        (hasPos
          ? { x: pog.positionX, y: typeof pog.positionY === 'number' ? pog.positionY : 0, z: pog.positionZ, dimension: pog.dimension ?? null }
          : null),
      roleId,
    };
    // Write the record first: the jail module removes the role it lists on release.
    let recordId = existingRow ? existingRow.id : null;
    if (existingRow) {
      await takaro.variable.variableControllerUpdate(existingRow.id, { value: JSON.stringify(record) });
    } else {
      const created = await takaro.variable.variableControllerCreate({
        key: JAIL_RECORD_KEY,
        value: JSON.stringify(record),
        gameServerId: data.gameServerId,
        moduleId: jail.moduleId,
        playerId: pog.playerId,
      });
      recordId = created.data.data.id;
    }
    if (roleId) {
      try {
        await takaro.player.playerControllerAssignRole(pog.playerId, roleId, { gameServerId: data.gameServerId });
      } catch (err) {
        console.log(`heist: could not assign jailed role: ${err?.message ?? err}`);
        record.roleId = null;
        await takaro.variable.variableControllerUpdate(recordId, { value: JSON.stringify(record) });
      }
    }
    return 'jailed';
  } catch (err) {
    console.log(`heist: jailing failed: ${err?.message ?? err}`);
    return 'error';
  }
}
