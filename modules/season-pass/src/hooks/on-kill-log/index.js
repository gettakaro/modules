import { data, takaro } from '@takaro/helpers';
import { createContext, loadState, pvpKill } from './sp-helpers.js';

// 7 Days to Die also sends every chat line as a log line: a player could type a fake kill message.
// Anchored to the start, so a player name that contains this text cannot hide a real kill line.
const CHAT_LINE = /^(?:\S+ \S+ INF )?(?:Chat handled by mod '[^']*': )?Chat \(from '/;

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
  if (ctx.cfg.pvpKillXp <= 0 || !pattern || !msg || CHAT_LINE.test(msg)) return;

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
