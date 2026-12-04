import { data, TakaroUserError, checkPermission } from '@takaro/helpers';
import {
  readConfig,
  textContext,
  loadState,
  saveState,
  withLock,
  isActive,
  newRound,
  deduct,
  broadcast,
  money,
  pot,
  refundNow,
  nameList,
  nameOf,
  minutesLeft,
  advance,
  beginCancel,
  finishPayments,
  PLAY_PERMISSION,
  HOST_PERMISSION,
  MANAGE_PERMISSION,
} from './royale-helpers.js';

function requireManage(pog) {
  if (!checkPermission(pog, MANAGE_PERMISSION)) throw new TakaroUserError('Only admins can do that.');
}

async function status(state, cfg, ctx, player) {
  const pm = (m) => player.pm(m);
  if (!state || !isActive(state)) {
    const wait = cooldownLeft(state, cfg);
    await pm(`No Text Royale right now. ${wait > 0 ? `Next one can start in ${wait} min.` : `Start one with ${ctx.prefix}royale.`}`);
    return;
  }
  const names = state.players.map((p) => p.name);
  if (state.status === 'lobby') {
    await pm(`Text Royale lobby: ${state.players.length} joined (${nameList(names)}). Entry ${money(state.fee, ctx)}, pot ${money(pot(state), ctx)}. Starts in ${minutesLeft(state, Date.now())} min.`);
    await pm(`Join with ${ctx.prefix}royalejoin.${cfg.betsEnabled && ctx.economyEnabled ? ` Not fighting? Bet with ${ctx.prefix}royalebet <player> <amount>.` : ''}`);
    return;
  }
  if (state.status === 'running') {
    const alive = state.alive.map((id) => nameOf(state, id));
    await pm(`Text Royale in progress: ${alive.length} of ${state.players.length} still standing (${nameList(alive)}).`);
    return;
  }
  await pm('Text Royale is paying out. Try again in a minute.');
}

function cooldownLeft(state, cfg) {
  if (!state?.finishedAt || cfg.cooldownMinutes <= 0) return 0;
  const ms = Date.parse(state.finishedAt) + cfg.cooldownMinutes * 60000 - Date.now();
  return ms > 0 ? Math.ceil(ms / 60000) : 0;
}

async function open(cfg, ctx, player, pog, moduleId) {
  if (!checkPermission(pog, HOST_PERMISSION)) throw new TakaroUserError('You do not have permission to start a Text Royale.');
  if (!checkPermission(pog, PLAY_PERMISSION)) throw new TakaroUserError('You do not have permission to play Text Royale.');
  if (cfg.entryFee > 0 && !ctx.economyEnabled) {
    throw new TakaroUserError('Text Royale has an entry fee, but the economy is off on this server. Ask an admin.');
  }
  const opened = await withLock(moduleId, async ({ row, state }) => {
    if (isActive(state)) return { already: true, state };
    const wait = checkPermission(pog, MANAGE_PERMISSION) ? 0 : cooldownLeft(state, cfg);
    if (wait > 0) throw new TakaroUserError(`The next Text Royale can start in ${wait} min.`);
    const round = newRound(cfg, player, Date.now());
    if (round.fee > 0) {
      try {
        await deduct(player.id, round.fee);
      } catch {
        throw new TakaroUserError(`You need ${money(round.fee, ctx)} to start a Text Royale.`);
      }
    }
    round.players.push({ playerId: player.id, name: player.name, gameId: pog.gameId });
    try {
      await saveState(moduleId, row, round);
    } catch (err) {
      console.log(`text-royale: could not save the new round: ${err}`);
      if (round.fee > 0) await refundNow(player.id, round.fee);
      throw new TakaroUserError('Starting the Text Royale failed. Your entry fee was refunded.');
    }
    return { state: round };
  });
  if (opened.already) return status(opened.state, cfg, ctx, player);
  const round = opened.state;
  await broadcast(`${player.name} opened a Text Royale! Entry: ${round.fee > 0 ? money(round.fee, ctx) : 'free'}. Type ${ctx.prefix}royalejoin in the next ${cfg.lobbyMinutes} min (need ${cfg.minPlayers} players).`);
  if (cfg.betsEnabled && ctx.economyEnabled) {
    await broadcast(`Not fighting? Bet on a fighter with ${ctx.prefix}royalebet <player> <amount>. Winners split the pot.`);
  }
  await player.pm(`You are in! ${round.fee > 0 ? `${money(round.fee, ctx)} paid. ` : ''}Full refund if fewer than ${cfg.minPlayers} join.`);
}

async function main() {
  const { player, pog, arguments: args, chatMessage, module: mod } = data;
  const moduleId = mod.moduleId;
  const cfg = readConfig(mod.userConfig);
  const ctx = await textContext();
  // The raw chat line wins: it is what the player typed. Falls back to the parsed argument.
  const typed = typeof chatMessage?.msg === 'string' ? /^\S+\s+(\S+)/.exec(chatMessage.msg.trim())?.[1] : undefined;
  const action = String(typed ?? args.action ?? '').toLowerCase().trim();

  switch (action) {
    case '':
    case '-':
    case 'open':
    case 'start-lobby': {
      const { state } = await loadState(moduleId);
      if (isActive(state)) return status(state, cfg, ctx, player);
      return open(cfg, ctx, player, pog, moduleId);
    }
    case 'status':
    case 'info': {
      const { state } = await loadState(moduleId);
      return status(state, cfg, ctx, player);
    }
    case 'start': {
      requireManage(pog);
      const res = await withLock(moduleId, async ({ row, state }) => {
        if (state?.status !== 'lobby') throw new TakaroUserError('There is no open Text Royale lobby.');
        return advance(moduleId, row, state, cfg, ctx, { force: true });
      });
      await player.pm(res.state.status === 'running' ? 'Text Royale started.' : 'Not enough players: the Text Royale was cancelled and refunded.');
      return;
    }
    case 'cancel': {
      requireManage(pog);
      const res = await withLock(moduleId, async ({ row, state }) => {
        if (!state || !['lobby', 'running'].includes(state.status)) throw new TakaroUserError('There is no Text Royale to cancel.');
        const started = await beginCancel(moduleId, row, state, 'admin');
        await broadcast('Text Royale was cancelled by an admin. Entry fees and bets are refunded.');
        return finishPayments(moduleId, started.row, started.state, ctx);
      });
      const pending = (res.state.payments ?? []).filter((p) => !p.done).length;
      await player.pm(pending ? `Cancelled. ${pending} refund(s) failed and are retried every minute.` : 'Cancelled and everybody refunded.');
      return;
    }
    default:
      throw new TakaroUserError(`Unknown option "${action}". Use ${ctx.prefix}royale, ${ctx.prefix}royale status, ${ctx.prefix}royalejoin or ${ctx.prefix}royalebet <player> <amount>.`);
  }
}

await main();
