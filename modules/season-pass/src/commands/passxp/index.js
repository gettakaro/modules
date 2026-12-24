import { data, TakaroUserError } from '@takaro/helpers';
import { createContext, loadState, adminXp, playerName, getPog, tierOf, rulesOf, canManage, texts, pmTo, fmt, MAX_ADMIN_XP } from './sp-helpers.js';

async function main() {
  const { pog, arguments: args } = data;
  if (!canManage(pog)) throw new TakaroUserError('You do not have permission to change season XP.');
  const ctx = createContext(data);
  const t = await texts(ctx);
  const usage = `Use: ${t.prefix}passxp <player> <amount>. A negative amount removes XP.`;
  const target = args?.player;
  if (!target || !target.playerId) throw new TakaroUserError(`Name the player. ${usage}`);
  const amount = Number(args?.amount);
  if (args?.amount === '' || args?.amount === null || args?.amount === undefined || !Number.isInteger(amount) || amount === 0) {
    throw new TakaroUserError(`The amount must be a whole number, not 0. ${usage}`);
  }
  if (Math.abs(amount) > MAX_ADMIN_XP) throw new TakaroUserError(`The amount can be at most ${fmt(MAX_ADMIN_XP)} XP at a time.`);

  const { state } = await loadState(ctx);
  if (!state.current) throw new TakaroUserError(`No season is running. Start one first: ${t.prefix}seasonstart`);

  const res = await adminXp(ctx, state.current, target.playerId, amount);
  const name = await playerName(target.playerId);
  if (res.change === 0) {
    await pmTo(ctx, pog.gameId, `${name} has no season XP to remove.`);
    return;
  }
  const total = `${fmt(res.xp)} XP, tier ${tierOf(rulesOf(ctx, state.current), res.xp)}`;
  await pmTo(ctx, pog.gameId, `${res.change > 0 ? 'Gave' : 'Removed'} ${fmt(Math.abs(res.change))} XP ${res.change > 0 ? 'to' : 'from'} ${name}. Now: ${total}.`);
  if (target.playerId !== pog.playerId) {
    const targetPog = target.gameId ? target : await getPog(ctx, target.playerId).catch(() => null);
    if (targetPog?.online !== false) {
      await pmTo(ctx, targetPog?.gameId, `An admin ${res.change > 0 ? 'gave you' : 'removed'} ${fmt(Math.abs(res.change))} season XP. You now have ${total}.`);
    }
  }
}

await main();
