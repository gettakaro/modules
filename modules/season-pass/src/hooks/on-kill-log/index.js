import { data, takaro } from '@takaro/helpers';
import { createContext, loadState, pvpKill, playerText, is7d2d, DEFAULT_KILL_LOG_PATTERN } from './sp-helpers.js';

/** Online players of this game server with their name. Killer and victim are both online at kill time. */
async function onlinePlayers(gameServerId) {
  const pogs = [];
  for (let page = 0; page < 100; page++) {
    const batch = (
      await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
        filters: { gameServerId: [gameServerId], online: [true] },
        limit: 100,
        page,
      })
    ).data.data;
    pogs.push(...batch);
    if (batch.length < 100) break;
  }
  const names = new Map();
  for (let i = 0; i < pogs.length; i += 100) {
    const ids = pogs.slice(i, i + 100).map((p) => p.playerId);
    const players = (await takaro.player.playerControllerSearch({ filters: { id: ids }, limit: ids.length })).data.data;
    for (const p of players) names.set(p.id, p.name);
  }
  return pogs.map((pog) => ({ pog, name: names.get(pog.playerId) }));
}

async function main() {
  const { gameServerId, eventData } = data;
  const ctx = createContext(data);
  const pattern = ctx.cfg.killLogPattern;
  const msg = String((eventData && eventData.msg) || '').trim();
  // A server log also carries text players choose (chat lines, console command echoes): such a line
  // never counts, whatever the pattern says.
  if (ctx.cfg.pvpKillXp <= 0 || !pattern || !msg || playerText(msg)) return;

  let match;
  try {
    match = new RegExp(pattern).exec(msg);
  } catch (err) {
    console.error(`season-pass: killLogPattern is not a valid regular expression: ${err}`);
    return;
  }
  if (!match || !match.groups || !match.groups.victim || !match.groups.killer) return;
  const victimName = match.groups.victim.trim();
  const killerName = match.groups.killer.trim();
  if (victimName === killerName) return;
  // The built-in pattern is 7 Days to Die's kill line. On another game a log line of that shape could
  // be player text, so there the admin has to set a pattern for that game.
  if (pattern === DEFAULT_KILL_LOG_PATTERN && !(await is7d2d(ctx))) {
    console.log('season-pass: the default kill log pattern only runs on 7 Days to Die: set "PvP kill log pattern" for this game');
    return;
  }

  const { state } = await loadState(ctx);
  if (!state.current) return;

  const online = await onlinePlayers(gameServerId);
  const victims = online.filter((p) => p.name === victimName).map((p) => p.pog);
  const killers = online.filter((p) => p.name === killerName).map((p) => p.pog);
  if (!victims.length || !killers.length) {
    // "killed by" also matches PvE lines on some games; only player-on-player kills count.
    console.log(`season-pass: log kill "${killerName}" -> "${victimName}" is not between two online players`);
    return;
  }
  if (victims.length > 1 || killers.length > 1) {
    console.log(`season-pass: log kill "${killerName}" -> "${victimName}" is ambiguous (two online players share a name), not counted`);
    return;
  }
  if (!(await pvpKill(ctx, state.current, killers[0], victims[0].playerId))) {
    console.log('season-pass: PvP kill on the same victim inside the cooldown, not counted');
  }
}

await main();
