import { data, checkPermission, TakaroUserError } from '@takaro/helpers';
import {
  DAY,
  MANAGE_PERMISSION,
  allCodes,
  configCodes,
  createCode,
  currencyCap,
  deleteCode,
  describeReward,
  expiryText,
  findCode,
  formatDate,
  normalizeCode,
  parseItemTokens,
  redemptions,
  safeReward,
  setDisabled,
  textContext,
  usesOf,
  usesText,
  validCode,
  wholeNumber,
  wordsAfterTrigger,
} from './promo-helpers.js';

const MAX_LIST = 15;
const MAX_LOG = 10;
const MAX_DAYS = 3650;

function usage(prefix) {
  return [
    `${prefix}promo create <CODE> <amount> [maxUses] [days] [item:amount ...] (0 = no limit / never expires)`,
    `${prefix}promo disable <CODE> / ${prefix}promo enable <CODE> / ${prefix}promo delete <CODE>`,
    `${prefix}promo list / ${prefix}promo info <CODE> / ${prefix}promo log`,
  ];
}

async function requireCode(gameServerId, mod, raw, prefix, action) {
  const code = normalizeCode(raw);
  if (!code) throw new TakaroUserError(`Usage: ${prefix}promo ${action} <CODE>`);
  const def = validCode(code) ? await findCode(gameServerId, mod, code) : null;
  if (!def) throw new TakaroUserError(`Code ${code} does not exist. See ${prefix}promo list.`);
  return def;
}

async function create(ctx, words) {
  const { gameServerId, mod, player, prefix, currency, nowMs } = ctx;
  const config = mod.userConfig;
  const [rawCode, rawAmount, rawUses = '0', rawDays = '0', ...itemTokens] = words;
  if (!rawCode || rawAmount === undefined) {
    throw new TakaroUserError(`Usage: ${usage(prefix)[0]}`);
  }
  const code = normalizeCode(rawCode);
  if (!validCode(code)) throw new TakaroUserError('A code is 3 to 32 letters, digits, - or _.');
  const cap = currencyCap(config);
  const amount = wholeNumber(rawAmount, cap);
  if (amount === null) throw new TakaroUserError(`The amount must be a whole number from 0 to ${cap}.`);
  const maxUses = wholeNumber(rawUses, 1000000);
  if (maxUses === null) throw new TakaroUserError('Max uses must be a whole number (0 = no limit).');
  const days = wholeNumber(rawDays, MAX_DAYS);
  if (days === null) throw new TakaroUserError(`Days must be a whole number from 0 to ${MAX_DAYS} (0 = never expires).`);
  const parsed = parseItemTokens(itemTokens);
  if (parsed.error) throw new TakaroUserError(parsed.error);
  if (amount === 0 && parsed.items.length === 0) throw new TakaroUserError('Give the code a currency amount, items, or both.');
  if (configCodes(config).has(code)) throw new TakaroUserError(`Code ${code} is defined in the module config. Pick another name.`);

  const def = {
    // A new id per creation: remaking a deleted code starts fresh (old redemptions do not block it).
    id: `${nowMs.toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`,
    code,
    currency: amount,
    maxUses,
    expiresAt: days > 0 ? nowMs + days * DAY : null,
    items: parsed.items,
    createdBy: player.name,
    createdAt: nowMs,
  };
  if (!(await createCode(gameServerId, mod.moduleId, def))) {
    throw new TakaroUserError(`Code ${code} already exists. Delete it first with ${prefix}promo delete ${code}.`);
  }
  const reward = await describeReward(safeReward(def, config).reward, currency);
  await ctx.pm(`Code ${code} created: ${reward}. ${usesText(def, 0)}, ${expiryText(def, nowMs)}.`);
  await ctx.pm(`Players redeem it with ${prefix}redeem ${code}`);
}

async function list(ctx) {
  const { gameServerId, mod, currency, nowMs, prefix } = ctx;
  const codes = await allCodes(gameServerId, mod);
  if (codes.length === 0) {
    await ctx.pm(`No promo codes yet. Make one with ${prefix}promo create <CODE> <amount>.`);
    return;
  }
  await ctx.pm(`Promo codes (${codes.length}):`);
  for (const def of codes.slice(0, MAX_LIST)) {
    const { reward } = safeReward(def, mod.userConfig);
    const what = reward ? await describeReward(reward, currency) : 'not set up correctly';
    const state = def.disabled ? 'DISABLED' : expiryText(def, nowMs);
    await ctx.pm(`${def.code}${def.source === 'config' ? ' (config)' : ''}: ${what}. ${usesText(def, def.used)}, ${state}.`);
  }
  if (codes.length > MAX_LIST) await ctx.pm(`...and ${codes.length - MAX_LIST} more.`);
}

async function info(ctx, raw) {
  const { gameServerId, mod, currency, nowMs, prefix } = ctx;
  const def = await requireCode(gameServerId, mod, raw, prefix, 'info');
  const used = await usesOf(gameServerId, mod.moduleId, def);
  const { reward, error } = safeReward(def, mod.userConfig);
  await ctx.pm(
    `${def.code}${def.source === 'config' ? ' (config)' : ''}: ${reward ? await describeReward(reward, currency) : `not set up correctly (${error})`}.`,
  );
  await ctx.pm(`${usesText(def, used)}, ${def.disabled ? 'DISABLED' : expiryText(def, nowMs)}.${def.createdBy ? ` Made by ${def.createdBy}.` : ''}`);
  const rows = await redemptions(gameServerId, mod.moduleId, def);
  if (rows.length === 0) {
    await ctx.pm('Nobody redeemed it yet.');
    return;
  }
  const shown = rows.slice(0, 5).map((r) => r.name).join(', ');
  await ctx.pm(`Redeemed by ${rows.length} player(s), newest first: ${shown}${rows.length > 5 ? ', ...' : ''}.`);
}

async function log(ctx) {
  const { gameServerId, mod, currency } = ctx;
  const rows = await redemptions(gameServerId, mod.moduleId, null);
  if (rows.length === 0) {
    await ctx.pm('No codes redeemed yet.');
    return;
  }
  await ctx.pm(`Last ${Math.min(MAX_LOG, rows.length)} of ${rows.length} redemptions:`);
  for (const r of rows.slice(0, MAX_LOG)) {
    const notes = [];
    if (r.payUnknown) notes.push(`${currency} payout unclear, check the balance`);
    if (r.itemsFailed > 0) notes.push(`${r.itemsFailed} item(s) not given yet`);
    if (r.itemsUnclear > 0) notes.push(`${r.itemsUnclear} item(s) maybe not given`);
    const extra = notes.length > 0 ? ` (${notes.join('; ')})` : '';
    await ctx.pm(`${formatDate(r.at)}: ${r.name} redeemed ${r.code}, ${r.currency} ${currency}${extra}.`);
  }
}

async function main() {
  const { gameServerId, player, pog, module: mod, arguments: args, chatMessage } = data;
  const { prefix, currency } = await textContext(gameServerId);
  if (!checkPermission(pog, MANAGE_PERMISSION)) {
    throw new TakaroUserError('You are not allowed to manage promo codes.');
  }

  const words = wordsAfterTrigger(chatMessage, prefix, [String(args.action ?? ''), String(args.details ?? '')]);
  const action = String(words[0] ?? 'help').toLowerCase();
  const rest = words.slice(1);
  const ctx = { gameServerId, mod, player, prefix, currency, nowMs: Date.now(), pm: (m) => pog.pm(m) };

  switch (action) {
    case 'create':
    case 'add':
      return create(ctx, rest);
    case 'list':
      return list(ctx);
    case 'info':
      return info(ctx, rest[0]);
    case 'log':
      return log(ctx);
    case 'disable':
    case 'enable': {
      const def = await requireCode(gameServerId, mod, rest[0], prefix, action);
      const disable = action === 'disable';
      if (def.disabled === disable) {
        await pog.pm(`Code ${def.code} is already ${disable ? 'disabled' : 'enabled'}.`);
        return;
      }
      await setDisabled(gameServerId, mod.moduleId, def, disable);
      await pog.pm(`Code ${def.code} is now ${disable ? 'disabled' : 'enabled'}.`);
      return;
    }
    case 'delete':
    case 'remove': {
      const def = await requireCode(gameServerId, mod, rest[0], prefix, 'delete');
      if (def.source === 'config') {
        throw new TakaroUserError(`Code ${def.code} is defined in the module config. Remove it there, or use ${prefix}promo disable ${def.code}.`);
      }
      if (!(await deleteCode(gameServerId, mod.moduleId, def))) {
        throw new TakaroUserError(`Code ${def.code} could not be deleted, it still works. Please try again.`);
      }
      await pog.pm(`Code ${def.code} deleted. Its redemptions stay in ${prefix}promo log.`);
      return;
    }
    default:
      for (const line of usage(prefix)) await pog.pm(line);
  }
}

await main();
