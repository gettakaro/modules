import { data, TakaroUserError, checkPermission } from '@takaro/helpers';
import { readConfig, textContext, loadState, withLock, takeMoney, saveAfterPayment, money, clean, BET_CAP, PLAY_PERMISSION } from './royale-helpers.js';

/**
 * { name, amount } from the raw chat line: Takaro gives text arguments only their first word,
 * and player names can have spaces. "/royalebet Big Bob 50" -> { name: 'Big Bob', amount: '50' }.
 */
function parseInput(args, chatMessage) {
  const line = clean(typeof chatMessage?.msg === 'string' ? chatMessage.msg : '');
  const m = /^\S+\s+(.+?)\s+(\S+)$/.exec(line);
  if (m) return { name: m[1], amount: m[2] };
  return { name: String(args.player ?? ''), amount: String(args.amount ?? '') };
}

/** Exact name (any case) first, then a unique start of a name. */
function findTarget(players, name) {
  const want = name.toLowerCase();
  const exact = players.filter((p) => p.name.toLowerCase() === want);
  if (exact.length === 1) return exact[0];
  const starts = players.filter((p) => p.name.toLowerCase().startsWith(want));
  if (starts.length === 1) return starts[0];
  return starts.length > 1 ? 'many' : null;
}

async function main() {
  const { player, pog, arguments: args, chatMessage, module: mod } = data;
  const moduleId = mod.moduleId;
  const cfg = readConfig(mod.userConfig);
  const ctx = await textContext();
  const usage = `Usage: ${ctx.prefix}royalebet <player> <amount>`;
  if (!checkPermission(pog, PLAY_PERMISSION)) throw new TakaroUserError('You do not have permission to play Text Royale.');
  if (!cfg.betsEnabled) throw new TakaroUserError('Betting is turned off for Text Royale.');
  if (!ctx.economyEnabled) throw new TakaroUserError('The economy is off on this server, so betting is not possible.');

  const input = parseInput(args, chatMessage);
  if (!/^\d+$/.test(input.amount) || !input.name || input.name === '-') throw new TakaroUserError(usage);
  const amount = Number(input.amount);
  const maxBet = cfg.maxBet > 0 ? cfg.maxBet : BET_CAP;
  if (!Number.isSafeInteger(amount) || amount < cfg.minBet || amount > maxBet) {
    throw new TakaroUserError(`Bets must be ${cfg.minBet} to ${maxBet} ${ctx.currency}.`);
  }

  const { state: peek } = await loadState(moduleId);
  if (peek?.status !== 'lobby') throw new TakaroUserError('You can only bet while a Text Royale lobby is open.');

  const res = await withLock(moduleId, async ({ row, state }) => {
    if (state?.status !== 'lobby' || Date.now() >= Date.parse(state.closesAt)) throw new TakaroUserError('The Text Royale lobby just closed, bets are closed.');
    if (state.players.some((p) => p.playerId === player.id)) throw new TakaroUserError('Fighters cannot bet. Good luck in the arena!');
    if (state.bets.some((b) => b.playerId === player.id)) throw new TakaroUserError('You already placed a bet this round.');
    const target = findTarget(state.players, input.name);
    if (target === 'many') throw new TakaroUserError(`More than one fighter matches "${input.name}". Type more of the name.`);
    if (!target) throw new TakaroUserError(`"${input.name}" is not in this Text Royale. Check ${ctx.prefix}royale status.`);
    await takeMoney(player.id, amount, `You do not have ${money(amount, ctx)}.`);
    const bet = { playerId: player.id, name: player.name, gameId: pog.gameId, target: target.playerId, amount };
    const next = { ...state, bets: [...state.bets, bet] };
    const landed = (s) => s?.id === state.id && s.bets.some((b) => b.playerId === player.id);
    await saveAfterPayment(moduleId, row, next, landed, player.id, amount, 'Placing the bet failed, your money was refunded. Try again.');
    return { target, next };
  });

  const pool = res.next.bets.reduce((s, b) => s + b.amount, 0);
  await player.pm(`Bet placed: ${money(amount, ctx)} on ${res.target.name}. Betting pool is now ${money(pool, ctx)}. If nobody backed the winner, all bets are refunded.`);
}

await main();
