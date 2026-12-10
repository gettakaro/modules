import { takaro, checkPermission } from '@takaro/helpers';

export const PERM_RECEIVE = 'EVENT_ALERTS_RECEIVE';
export const PERM_MANAGE = 'EVENT_ALERTS_MANAGE';
export const PERM_HIDDEN = 'EVENT_ALERTS_HIDDEN';

const MIN_MS = 60 * 1000;
// Takaro can hand a hook the same event more than once (job retries, repeated new-IP events).
const DUPLICATE_WINDOW_MS = 10 * MIN_MS;
const FIRST_JOIN_WINDOW_MS = 10 * MIN_MS;
const DISCORD_MAX = 1900;
const INGAME_MAX = 400;
const PAGE_SIZE = 100;

/** Code-side defaults, so a partial or old config still works. Keys match the config properties. */
export const EVENT_DEFAULTS = {
  join: { enabled: false, template: '{player} joined {server} ({online} online)', cooldownSeconds: 300, maxPerMinute: 10 },
  firstJoin: { enabled: true, template: 'New player {player} joined {server} for the first time', cooldownSeconds: 0, maxPerMinute: 10 },
  death: { enabled: false, template: '{player} died at {x} {y} {z}', cooldownSeconds: 60, maxPerMinute: 10 },
  pvpKill: { enabled: true, template: '{killer} killed {player}', cooldownSeconds: 0, maxPerMinute: 10 },
  ban: { enabled: true, template: '{player} was banned ({scope}, until {until}): {reason}', cooldownSeconds: 0, maxPerMinute: 10 },
  kick: { enabled: false, template: '{player} was kicked: {reason}', cooldownSeconds: 0, maxPerMinute: 10 },
  newIp: { enabled: false, template: '{player} connected from a new IP {ip} ({country})', cooldownSeconds: 0, maxPerMinute: 10 },
  lowPopulation: {
    enabled: false,
    template: 'Low population on {server}: {online} online, below {threshold} for {minutes} minutes',
    threshold: 3,
    minutes: 15,
    cooldownMinutes: 120,
    includeEmpty: false,
  },
};

/** Names admins type in `alerttest`, mapped to config keys. */
export const EVENT_NAMES = {
  join: 'join',
  firstjoin: 'firstJoin',
  death: 'death',
  kill: 'pvpKill',
  ban: 'ban',
  kick: 'kick',
  newip: 'newIp',
  lowpop: 'lowPopulation',
};

const TARGET_DEFAULTS = { toDiscord: true, toStaff: true, discordChannelId: '' };

export function toInt(value, fallback, min, max) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/** The merged settings of one event: code defaults, then the admin's values. */
export function eventConfig(userConfig, key) {
  const own = (userConfig && typeof userConfig[key] === 'object' && userConfig[key]) || {};
  const cfg = { ...TARGET_DEFAULTS, ...EVENT_DEFAULTS[key] };
  for (const [k, v] of Object.entries(own)) {
    if (v !== undefined && v !== null) cfg[k] = v;
  }
  // An emptied message box means "use the default text", never a bare prefix or an empty post.
  if (typeof cfg.template !== 'string' || cfg.template.trim() === '') cfg.template = EVENT_DEFAULTS[key].template;
  cfg.cooldownSeconds = toInt(cfg.cooldownSeconds, 0, 0, 86400);
  cfg.maxPerMinute = toInt(cfg.maxPerMinute, 0, 0, 1000);
  return cfg;
}

// ── Text ─────────────────────────────────────────────────────────────────────

/** Escapes Discord markdown in a value: no masked links, headers, spoilers or code blocks from player text. */
export function escapeMarkdown(text) {
  return String(text).replace(/[\\*_~`|>#[\]()-]/g, '\\$&');
}

/** Stops a player name or ban reason from pinging @everyone / @here / users / roles in Discord. */
export function defuseMentions(text) {
  return String(text)
    .replace(/@(everyone|here)/gi, '@​$1')
    .replace(/<@/g, '<​@');
}

function oneLine(text, max) {
  const flat = String(text).replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

/**
 * Fills {placeholders}. Unknown ones stay as typed, so a typo is visible. Values are made safe;
 * the admin's own template text is not touched (it may ping a role on purpose).
 */
export function fill(template, values, { discord = false } = {}) {
  const text = String(template ?? '').replace(/\{(\w+)\}/g, (match, name) => {
    const value = values[name];
    if (value === undefined || value === null) return match;
    const flat = String(value).replace(/[\r\n]+/g, ' ');
    return discord ? defuseMentions(escapeMarkdown(flat)) : flat;
  });
  return oneLine(text, discord ? DISCORD_MAX : INGAME_MAX);
}

/** Masks an IP unless the admin wants the full address: 203.0.113.7 -> 203.0.x.x, 2001:db8::1 -> 2001:db8:x:x */
export function maskIp(ip, showFullIp) {
  if (!ip) return 'unknown';
  if (showFullIp) return String(ip);
  let s = String(ip).trim();
  // [v6]:port, then IPv4 in IPv6 form (::ffff:1.2.3.4) and 1.2.3.4:port: reduce to the bare address.
  s = s.replace(/^\[([^\]]+)\](:\d+)?$/, '$1').replace(/^::ffff:(?=\d+\.)/i, '');
  const v4 = s.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}(:\d+)?$/);
  if (v4) return `${v4[1]}.${v4[2]}.x.x`;
  if (!/^[0-9a-f:]+$/i.test(s) || !s.includes(':')) return 'masked';
  // Expand '::' so we always keep the first 2 of the 8 real groups (never the tail).
  const halves = s.split('::');
  if (halves.length > 2) return 'masked';
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const groups = halves.length === 2 ? [...head, ...Array(Math.max(8 - head.length - tail.length, 0)).fill('0'), ...tail] : head;
  if (groups.length !== 8) return 'masked';
  return `${groups[0]}:${groups[1]}:x:x`;
}

/** Short non-reversible tag of a value, so variable keys never hold a raw IP. */
export function tag(value) {
  let h = 5381;
  for (const ch of String(value)) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

// ── Lookups ──────────────────────────────────────────────────────────────────

export async function countOnline(gameServerId) {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
    filters: { gameServerId: [gameServerId], online: [true] },
    limit: 1,
  });
  return res.data.meta?.total ?? res.data.data.length;
}

export async function getServer(gameServerId) {
  const res = await takaro.gameserver.gameServerControllerGetOne(gameServerId);
  return res.data.data;
}

/** Adds {server} and {online} only when the template uses them: no API call otherwise. */
async function addLazyValues(template, values, gameServerId) {
  const out = { ...values };
  const t = String(template ?? '');
  if (out.server === undefined && t.includes('{server}')) {
    try {
      out.server = (await getServer(gameServerId)).name;
    } catch (err) {
      console.log(`event-alerts: could not read the server name: ${err.message}`);
      out.server = 'the server';
    }
  }
  if (out.online === undefined && t.includes('{online}')) {
    try {
      out.online = await countOnline(gameServerId);
    } catch (err) {
      console.log(`event-alerts: could not count online players: ${err.message}`);
      out.online = '?';
    }
  }
  return out;
}

export async function getSetting(key, gameServerId, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, gameServerId);
    const value = res.data.data.value;
    return value === undefined || value === null || value === '' ? fallback : value;
  } catch {
    return fallback;
  }
}

// ── Gates (atomic: of several callers only the first sees 1) ─────────────────

async function bumpRow(key, scope, ttlMs) {
  const body = { key, amount: 1, expiresAt: new Date(Date.now() + Math.max(ttlMs, 1000)).toISOString() };
  if (scope.gameServerId) body.gameServerId = scope.gameServerId;
  if (scope.playerId) body.playerId = scope.playerId;
  if (scope.moduleId) body.moduleId = scope.moduleId;
  const res = await takaro.variable.variableControllerIncrement(body);
  return res.data.data;
}

async function bump(key, scope, ttlMs) {
  return Number((await bumpRow(key, scope, ttlMs)).value);
}

/** Atomic claim: the row when this caller is the first (value 1), otherwise null. */
export async function claim(key, scope, ttlMs) {
  const row = await bumpRow(key, scope, ttlMs);
  return Number(row.value) === 1 ? row : null;
}

export async function firstTime(key, scope, ttlMs) {
  return Boolean(await claim(key, scope, ttlMs));
}

/** Gives a claim back (the work it guarded did not happen), so a later try can take it. */
export async function release(row) {
  if (!row || !row.id) return;
  try {
    await takaro.variable.variableControllerDelete(row.id);
  } catch (err) {
    console.log(`event-alerts: could not release ${row.key}: ${err.message}`);
  }
}

/** True when the alert reached someone. */
export function delivered(res) {
  return Boolean(res && (res.staff > 0 || res.discord === 'sent'));
}

// ── Delivery ─────────────────────────────────────────────────────────────────

async function staffRecipients(gameServerId) {
  const out = [];
  for (let page = 0; page < 20; page++) {
    const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
      filters: { gameServerId: [gameServerId], online: [true] },
      page,
      limit: PAGE_SIZE,
    });
    for (const pog of res.data.data) {
      if (checkPermission(pog, PERM_RECEIVE)) out.push(pog);
    }
    const total = res.data.meta?.total ?? res.data.data.length;
    if ((page + 1) * PAGE_SIZE >= total || res.data.data.length === 0) break;
  }
  return out;
}

/** A Discord channel id is a long number. Empty or anything else means: no Discord call at all. */
export function validChannel(id) {
  const s = String(id ?? '').trim();
  return /^\d{15,25}$/.test(s) ? s : null;
}

export function channelFor(cfg, userConfig) {
  const own = String(cfg.discordChannelId ?? '').trim();
  return own || String(userConfig.discordChannelId ?? '').trim();
}

/**
 * PMs online staff and posts to Discord. The two are independent: one failing never stops the other.
 * Sequential on purpose (sandbox limit of 16 parallel requests).
 * Returns { staff: number, discord: 'sent' | 'off' | 'no-channel' | 'bad-channel' | 'failed' | 'duplicate' }.
 */
export async function deliver({ gameServerId, moduleId, userConfig, cfg, values, discordOnceKey }) {
  const result = { staff: 0, discord: 'off' };
  const prefix = String(userConfig.staffPrefix ?? '[Alert]').trim();

  if (cfg.toStaff) {
    const text = fill(prefix ? `${prefix} ${cfg.template}` : cfg.template, values);
    try {
      for (const pog of await staffRecipients(gameServerId)) {
        try {
          await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
            message: text,
            opts: { recipient: { gameId: pog.gameId } },
          });
          result.staff++;
        } catch (err) {
          console.log(`event-alerts: PM to ${pog.gameId} failed: ${err.message}`);
        }
      }
    } catch (err) {
      console.log(`event-alerts: could not list online staff: ${err.message}`);
    }
  }

  if (cfg.toDiscord) {
    const raw = channelFor(cfg, userConfig);
    const channel = validChannel(raw);
    if (!raw) {
      result.discord = 'no-channel';
    } else if (!channel) {
      result.discord = 'bad-channel';
      console.log(`event-alerts: '${raw}' is not a Discord channel id, Discord skipped`);
    } else {
      let once = null;
      try {
        // A global ban runs this hook once per game server; post it to a channel only once.
        once = discordOnceKey ? await claim(`${discordOnceKey}:${channel}`, { moduleId }, DUPLICATE_WINDOW_MS) : null;
        if (!discordOnceKey || once) {
          await takaro.discord.discordControllerSendMessage(channel, { message: fill(cfg.template, values, { discord: true }) });
          result.discord = 'sent';
        } else {
          result.discord = 'duplicate';
        }
      } catch (err) {
        result.discord = 'failed';
        console.log(`event-alerts: Discord post failed: ${err.message}`);
        // Let another server's run of this global ban try the post.
        await release(once);
      }
    }
  }

  return result;
}

/**
 * The router for player events: on/off, duplicate check, per-player cooldown, per-minute cap, then delivery.
 * `eventId` identifies this one event (player + timestamp); the same id is alerted at most once.
 */
export async function routeAlert({ key, gameServerId, moduleId, userConfig, playerId, eventId, values, discordOnceKey }) {
  const cfg = eventConfig(userConfig, key);
  if (!cfg.enabled) {
    console.log(`event-alerts: ${key} alerts are off`);
    return { skipped: 'off' };
  }
  if (!cfg.toStaff && !cfg.toDiscord) {
    console.log(`event-alerts: ${key} has no target (staff and Discord both off)`);
    return { skipped: 'no-target' };
  }

  if (eventId && !(await firstTime(`ea_once:${key}:${eventId}`, { gameServerId, moduleId }, DUPLICATE_WINDOW_MS))) {
    console.log(`event-alerts: ${key} ${eventId} was already alerted, skipping`);
    return { skipped: 'duplicate' };
  }

  // The per-minute cap goes first, so a muted alert does not use up the player's cooldown.
  let mutedNote = false;
  const bucket = Math.floor(Date.now() / MIN_MS);
  if (cfg.maxPerMinute > 0) {
    const n = await bump(`ea_rate:${key}:${bucket}`, { gameServerId, moduleId }, 2 * MIN_MS);
    if (n > cfg.maxPerMinute + 1) {
      console.log(`event-alerts: ${key} over ${cfg.maxPerMinute}/min, muted`);
      return { skipped: 'muted' };
    }
    mutedNote = n === cfg.maxPerMinute + 1;
  }

  if (!mutedNote && cfg.cooldownSeconds > 0 && playerId) {
    if (!(await firstTime(`ea_cd:${key}`, { gameServerId, playerId, moduleId }, cfg.cooldownSeconds * 1000))) {
      console.log(`event-alerts: ${key} for ${playerId} is on cooldown`);
      return { skipped: 'cooldown' };
    }
  }

  if (mutedNote) {
    // One summary line instead of the flood: the rest of this minute stays quiet.
    const note = { ...cfg, template: `More ${key} alerts this minute are muted (limit ${cfg.maxPerMinute} per minute)` };
    // Global bans run on every server: their note too goes to each channel once.
    const noteOnceKey = discordOnceKey ? `ea_dc:muted:${key}:${bucket}` : null;
    return deliver({ gameServerId, moduleId, userConfig, cfg: note, values, discordOnceKey: noteOnceKey });
  }
  const full = await addLazyValues(cfg.template, values, gameServerId);
  return deliver({ gameServerId, moduleId, userConfig, cfg, values: full, discordOnceKey });
}

/**
 * True when one of the player's roles grants EVENT_ALERTS_HIDDEN explicitly. Not via checkPermission:
 * that is true for ROOT, and root admins must still trigger alerts (e.g. a new IP on an admin account).
 */
export function isHidden(pog, moduleId) {
  const roles = (pog && Array.isArray(pog.roles) && pog.roles) || [];
  return roles.some((assignment) => {
    const perms = (assignment && assignment.role && assignment.role.permissions) || [];
    return perms.some((p) => {
      const perm = p && p.permission;
      if (!perm || perm.permission !== PERM_HIDDEN) return false;
      // Same name from another module does not count.
      const owner = (perm.module && perm.module.id) || perm.moduleId;
      return !owner || !moduleId || owner === moduleId;
    });
  });
}

export function eventIdOf(playerId, eventData, extra = '') {
  const ts = eventData && eventData.timestamp;
  if (!playerId || !ts) return null;
  return `${playerId}:${ts}${extra ? `:${extra}` : ''}`;
}

export function isFreshPog(pog, nowMs) {
  const created = pog && pog.createdAt ? new Date(pog.createdAt).getTime() : NaN;
  return Number.isFinite(created) && nowMs - created >= -MIN_MS && nowMs - created <= FIRST_JOIN_WINDOW_MS;
}

export { addLazyValues, DUPLICATE_WINDOW_MS, MIN_MS };
