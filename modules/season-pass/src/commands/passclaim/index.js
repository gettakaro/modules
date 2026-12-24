import { data, TakaroUserError } from '@takaro/helpers';
import { createContext, loadState, claimAll, withClaimLock, claimedText, canUse, texts, pmTo } from './sp-helpers.js';

function tierRange(tiers) {
  const min = Math.min(...tiers);
  const max = Math.max(...tiers);
  return min === max ? `tier ${min}` : `tiers ${min}-${max}`;
}

async function main() {
  const { pog } = data;
  const ctx = createContext(data);
  if (!canUse(ctx, pog)) throw new TakaroUserError('You do not have permission to use the season pass.');
  const t = await texts(ctx);
  const { state } = await loadState(ctx);
  const out = await withClaimLock(ctx, pog.playerId, () => claimAll(ctx, state, pog));
  if (!out) throw new TakaroUserError('Your last claim is still running. Try again in a few seconds.');
  const got = claimedText(out, t.currency);
  const lines = [];

  if (out.claimed.length > 0) {
    const n = out.claimed.length;
    lines.push(`Claimed ${n} reward${n === 1 ? '' : 's'} (${tierRange(out.claimed)})${got ? `: ${got}` : ''}.`);
  } else if (got) {
    lines.push(`Saved rewards delivered: ${got}.`);
  }
  if (out.saved > 0) lines.push(`${out.saved} reward${out.saved === 1 ? '' : 's'} could not be delivered now and ${out.saved === 1 ? 'is' : 'are'} saved for you. Type ${t.prefix}passclaim again later.`);
  if (out.retry > 0) lines.push('Claiming did not work right now. Nothing was lost: try again in a moment.');
  if (out.unclear > 0 || out.lost > 0) lines.push('Some rewards may not have arrived. Please ask an admin.');
  if (out.economyOff > 0) lines.push(`${out.economyOff} reward${out.economyOff === 1 ? ' is' : 's are'} waiting: the economy is off on this server, so ${t.currency} cannot be paid. Nothing is lost: ask an admin, then type ${t.prefix}passclaim`);
  if (out.left > 0) lines.push(`${out.left} more reward${out.left === 1 ? '' : 's'} to claim: type ${t.prefix}passclaim again.`);

  if (lines.length === 0) {
    if (out.seasons === 0) throw new TakaroUserError('No season is running right now, so there is nothing to claim.');
    if (out.locked > 0) {
      throw new TakaroUserError(`Nothing to claim. ${out.locked} premium reward${out.locked === 1 ? ' is' : 's are'} waiting: get the premium pass to claim ${out.locked === 1 ? 'it' : 'them'}.`);
    }
    throw new TakaroUserError(`Nothing to claim right now. Earn XP to reach the next tier: ${t.prefix}pass`);
  }
  for (const line of lines) await pmTo(ctx, pog.gameId, line);
}

await main();
