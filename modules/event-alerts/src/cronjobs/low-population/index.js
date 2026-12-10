import { data, takaro } from '@takaro/helpers';
import { eventConfig, toInt, getServer, countOnline, claim, release, delivered, deliver, MIN_MS } from './ea-helpers.js';

const SINCE_KEY = 'ea_lowpop_since';
const SENT_KEY = 'ea_lowpop_sent';

async function findSince(gameServerId, moduleId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [SINCE_KEY], gameServerId: [gameServerId], moduleId: [moduleId] },
  });
  return res.data.data.find((row) => !row.playerId) || null;
}

async function clearSince(gameServerId, moduleId) {
  const row = await findSince(gameServerId, moduleId);
  if (row) await takaro.variable.variableControllerDelete(row.id);
}

// A stretch not seen for this long is old (cron off, alert off, server down): start a new one.
const STALE_MS = 5 * MIN_MS;

/** When the current low stretch started. Each low reading also refreshes `seen`. */
async function lowSince(gameServerId, moduleId, nowMs) {
  const row = await findSince(gameServerId, moduleId);
  let since = nowMs;
  if (row) {
    try {
      const v = JSON.parse(row.value);
      if (Number.isFinite(v.since) && Number.isFinite(v.seen) && nowMs - v.seen <= STALE_MS) since = v.since;
    } catch {
      // unreadable: start over
    }
  }
  const value = JSON.stringify({ since, seen: nowMs });
  try {
    if (row) await takaro.variable.variableControllerUpdate(row.id, { value });
    else await takaro.variable.variableControllerCreate({ key: SINCE_KEY, value, gameServerId, moduleId });
  } catch (err) {
    // An overlapping run wrote it first: that start time is just as good.
    console.log(`event-alerts: could not store the low-population start: ${err.message}`);
  }
  return since;
}

async function main() {
  const { gameServerId, module: mod } = data;
  const userConfig = mod.userConfig;
  const moduleId = mod.moduleId;
  const cfg = eventConfig(userConfig, 'lowPopulation');
  if (!cfg.enabled) return;
  if (!cfg.toStaff && !cfg.toDiscord) {
    console.log('event-alerts: lowPopulation has no target (staff and Discord both off)');
    return;
  }
  const threshold = toInt(cfg.threshold, 3, 1, 1000);
  const minutes = toInt(cfg.minutes, 15, 0, 1440);
  const cooldownMinutes = toInt(cfg.cooldownMinutes, 120, 1, 10080);

  const server = await getServer(gameServerId);
  if (server.reachable === false) {
    console.log('event-alerts: server is offline, low-population check skipped');
    await clearSince(gameServerId, moduleId);
    return;
  }

  const online = await countOnline(gameServerId);
  // Empty does not count as low unless the admin wants it: the first player after an empty night
  // starts a fresh stretch instead of inheriting the whole night.
  if (online >= threshold || (online === 0 && !cfg.includeEmpty)) {
    await clearSince(gameServerId, moduleId);
    return;
  }

  const now = Date.now();
  const since = await lowSince(gameServerId, moduleId, now);
  const lowFor = Math.floor((now - since) / MIN_MS);
  if (lowFor < minutes) return;

  const sent = await claim(SENT_KEY, { gameServerId, moduleId }, cooldownMinutes * MIN_MS);
  if (!sent) {
    console.log('event-alerts: low-population alert is on cooldown');
    return;
  }
  const values = { server: server.name, online, threshold, minutes: lowFor };
  const res = await deliver({ gameServerId, moduleId, userConfig, cfg, values });
  // Reached nobody (no staff online, Discord off or failed): no cooldown, try again next minute.
  if (!delivered(res)) await release(sent);
  console.log(`event-alerts: low population (${online} online), staff ${res.staff}, Discord ${res.discord}`);
}

await main();
