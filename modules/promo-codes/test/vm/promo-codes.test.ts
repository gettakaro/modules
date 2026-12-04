import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const NOW = new Date('2026-12-04T12:00:00.000Z');
const REDEEM = [{ permission: 'PROMO_CODES_REDEEM' }];
const BOTH = [{ permission: 'PROMO_CODES_REDEEM' }, { permission: 'PROMO_CODES_MANAGE' }];

// The harness runs commands as one acting player; switch it to act as someone else.
function actAs(t: any, who: { player: any; pog: any }) {
  t.me ??= { player: t.context.player, pog: t.context.pog };
  t.context.player = who.player;
  t.context.pog = who.pog;
}
const me = (t: any) => t.me ?? { player: t.player, pog: t.pog };
const other = (t: any, i: number) => t.otherPlayers[i];
const balance = (t: any, who: any) => t.currency.balanceOf(who.player.id);
const pmsOf = (t: any, who: any) => t.client.pmsTo(who.pog.gameId);
const rows = (t: any, prefix: string) => t.variables.all.filter((r: any) => r.key.startsWith(prefix));

function run(t: any, who: any, name: string, line: string) {
  actAs(t, who);
  return t.runCommand(name, {}, { chatMessage: line });
}

async function ok(t: any, who: any, name: string, line: string) {
  const r = await run(t, who, name, line);
  expect(r.success, `${line}: ${t.userError(r) ?? JSON.stringify(r.logs)}`).to.be.true;
  return r;
}

async function fails(t: any, who: any, name: string, line: string, msg: string) {
  const r = await run(t, who, name, line);
  expect(r.success, line).to.be.false;
  expect(t.userError(r), line).to.equal(msg);
}

const twoPlayers = [
  { name: 'Bob', permissions: REDEEM },
  { name: 'Carol', permissions: REDEEM },
];

const tests = [
  createModuleTest({
    name: 'admin creates a code, a player redeems it once (case-insensitive)',
    module: MODULE,
    now: NOW,
    permissions: BOTH,
    otherPlayers: twoPlayers,
    test: async function () {
      await ok(this, me(this), 'promo', '/promo create Xmas2026 500 10 7');
      expect(pmsOf(this, me(this))).to.deep.equal([
        'Code XMAS2026 created: 500 test coin. 10/10 uses left, expires in 7d.',
        'Players redeem it with /redeem XMAS2026',
      ]);
      const bob = other(this, 0);
      await ok(this, bob, 'redeem', '/redeem xmas2026');
      expect(balance(this, bob)).to.equal(500);
      expect(pmsOf(this, bob)).to.deep.equal(['Code XMAS2026 redeemed: 500 test coin.']);
      await fails(this, bob, 'redeem', '/redeem XMAS2026', 'You already redeemed code XMAS2026.');
      expect(balance(this, bob)).to.equal(500);
    },
  }),

  createModuleTest({
    name: 'one player double-sending redeem is paid once',
    module: MODULE,
    now: NOW,
    permissions: REDEEM,
    userConfig: { codes: [{ code: 'SORRY', currency: 250 }] },
    test: async function () {
      const results = await Promise.all([1, 2, 3, 4].map(() => this.runCommand('redeem', {}, { chatMessage: '/redeem sorry' })));
      expect(results.filter((r) => r.success).length).to.equal(1);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(250);
      expect(rows(this, 'promo_uses:SORRY')[0].value).to.equal('1');
    },
  }),

  createModuleTest({
    name: 'two players racing for the last use: only one is paid',
    module: MODULE,
    now: NOW,
    permissions: REDEEM,
    otherPlayers: twoPlayers,
    userConfig: { codes: [{ code: 'LAST', currency: 100, maxUses: 1 }] },
    test: async function () {
      const bob = other(this, 0);
      const carol = other(this, 1);
      const runs = [];
      for (const who of [bob, carol, me(this), bob, carol]) {
        actAs(this, who);
        runs.push(this.runCommand('redeem', {}, { chatMessage: '/redeem LAST' }));
      }
      const results = await Promise.all(runs);
      expect(results.filter((r) => r.success).length).to.equal(1);
      const total = balance(this, bob) + balance(this, carol) + balance(this, me(this));
      expect(total).to.equal(100);
      expect(rows(this, 'promo_uses:LAST')[0].value).to.equal('1');
      expect(rows(this, 'promo_claim:LAST').length).to.equal(1);
    },
  }),

  createModuleTest({
    name: 'max uses: the third player gets "all used up"',
    module: MODULE,
    now: NOW,
    permissions: REDEEM,
    otherPlayers: twoPlayers,
    userConfig: { codes: [{ code: 'TWO', currency: 10, maxUses: 2 }] },
    test: async function () {
      await ok(this, other(this, 0), 'redeem', '/redeem TWO');
      await ok(this, other(this, 1), 'redeem', '/redeem TWO');
      await fails(this, me(this), 'redeem', '/redeem TWO', 'Code TWO is all used up.');
      expect(balance(this, me(this))).to.equal(0);
      expect(rows(this, 'promo_claim:TWO').length).to.equal(2);
    },
  }),

  createModuleTest({
    name: 'expired codes are refused (config date and chat-made days)',
    module: MODULE,
    now: NOW,
    permissions: REDEEM,
    userConfig: { codes: [{ code: 'OLD', currency: 10, expiresOn: '2026-12-03' }, { code: 'TODAY', currency: 10, expiresOn: '2026-12-04' }] },
    setup: function () {
      this.variables.insert({
        key: 'promo_def:GONE',
        value: JSON.stringify({ id: '1', code: 'GONE', currency: 5, maxUses: 0, expiresAt: NOW.getTime() - 1000, items: [] }),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
      });
    },
    test: async function () {
      await fails(this, me(this), 'redeem', '/redeem OLD', 'Code OLD has expired.');
      await fails(this, me(this), 'redeem', '/redeem gone', 'Code GONE has expired.');
      await ok(this, me(this), 'redeem', '/redeem today');
      expect(balance(this, me(this))).to.equal(10);
    },
  }),

  createModuleTest({
    name: 'unknown codes: clear PM, and guessing is blocked after the hourly limit',
    module: MODULE,
    now: NOW,
    permissions: REDEEM,
    userConfig: { maxWrongCodesPerHour: 2, codes: [{ code: 'REAL', currency: 10 }] },
    test: async function () {
      await fails(this, me(this), 'redeem', '/redeem NOPE', 'Code NOPE does not exist. Check the spelling.');
      await fails(this, me(this), 'redeem', '/redeem x', 'Code X does not exist. Check the spelling.');
      await fails(this, me(this), 'redeem', '/redeem REAL', 'Too many wrong codes. Please try again in an hour.');
      expect(balance(this, me(this))).to.equal(0);
      await fails(this, me(this), 'redeem', '/redeem', 'Usage: /redeem <CODE>');
    },
  }),

  createModuleTest({
    name: 'disable and enable a code',
    module: MODULE,
    now: NOW,
    permissions: BOTH,
    userConfig: { codes: [{ code: 'GIFT', currency: 20 }] },
    test: async function () {
      await ok(this, me(this), 'promo', '/promo disable gift');
      await fails(this, me(this), 'redeem', '/redeem GIFT', 'Code GIFT is disabled.');
      await ok(this, me(this), 'promo', '/promo enable GIFT');
      await ok(this, me(this), 'redeem', '/redeem GIFT');
      expect(balance(this, me(this))).to.equal(20);
    },
  }),

  createModuleTest({
    name: 'delete and remake a code: the new one can be redeemed again, the log keeps both',
    module: MODULE,
    now: NOW,
    random: [0.1, 0.2],
    permissions: BOTH,
    test: async function () {
      await ok(this, me(this), 'promo', '/promo create GIVE 100');
      await ok(this, me(this), 'redeem', '/redeem GIVE');
      await ok(this, me(this), 'promo', '/promo delete GIVE');
      await fails(this, me(this), 'redeem', '/redeem GIVE', 'Code GIVE does not exist. Check the spelling.');
      await ok(this, me(this), 'promo', '/promo create GIVE 50 0 0');
      await ok(this, me(this), 'redeem', '/redeem GIVE');
      expect(balance(this, me(this))).to.equal(150);
      expect(rows(this, 'promo_claim:GIVE').length).to.equal(2);
    },
  }),

  createModuleTest({
    name: 'failed payout releases both gates; retry pays once',
    module: MODULE,
    now: NOW,
    permissions: REDEEM,
    userConfig: { codes: [{ code: 'RETRY', currency: 70, maxUses: 1 }] },
    test: async function () {
      const add = this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!;
      add.onFirstCall().rejects(new Error('Request failed with status code 500'));
      await fails(
        this,
        me(this),
        'redeem',
        '/redeem RETRY',
        'Code RETRY could not be paid out right now. Nothing was used, please try again in a moment.',
      );
      expect(balance(this, me(this))).to.equal(0);
      expect(rows(this, 'promo_claim:').length).to.equal(0);
      expect(rows(this, 'promo_uses:RETRY')[0].value).to.equal('0');
      await ok(this, me(this), 'redeem', '/redeem RETRY');
      expect(balance(this, me(this))).to.equal(70);
      await fails(this, me(this), 'redeem', '/redeem RETRY', 'You already redeemed code RETRY.');
      expect(balance(this, me(this))).to.equal(70);
    },
  }),

  createModuleTest({
    name: 'payout of unknown outcome keeps the claim (never pays twice)',
    module: MODULE,
    now: NOW,
    permissions: REDEEM,
    userConfig: { codes: [{ code: 'MAYBE', currency: 70 }] },
    test: async function () {
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerGetOne!.rejects(new Error('Request failed with status code 500'));
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.onFirstCall().rejects(new Error('timeout'));
      await fails(this, me(this), 'redeem', '/redeem MAYBE', 'Code MAYBE had a problem and the test coin may not have arrived. Please tell an admin.');
      await fails(this, me(this), 'redeem', '/redeem MAYBE', 'You already redeemed code MAYBE.');
    },
  }),

  createModuleTest({
    name: 'items: currency is still paid when the game cannot give items; items arrive on next join',
    module: MODULE,
    now: NOW,
    permissions: REDEEM,
    userConfig: { codes: [{ code: 'KIT', currency: 30, items: [{ item: 'medicalBandage', amount: 5 }] }] },
    test: async function () {
      const give = this.client.stubs.gameserver.gameServerControllerGiveItem!;
      give.rejects(new Error('Request failed with status code 400'));
      await ok(this, me(this), 'redeem', '/redeem KIT');
      expect(balance(this, me(this))).to.equal(30);
      expect(pmsOf(this, me(this))).to.deep.equal([
        'Code KIT redeemed: 30 test coin, 5x medicalBandage.',
        '1 item(s) could not be given right now. You get them when you join next time.',
      ]);
      expect(rows(this, 'promo_pending:').length).to.equal(1);
      expect(JSON.parse(rows(this, 'promo_claim:KIT')[0].value).itemsFailed).to.equal(1);

      give.reset();
      give.resolves({ data: { data: {} } } as any);
      const hook = await this.runHook('promo-join');
      expect(hook.success, JSON.stringify(hook.logs)).to.be.true;
      expect(give.callCount).to.equal(1);
      expect(give.firstCall.args[2]).to.deep.equal({ name: 'medicalBandage', amount: 5, quality: '' });
      expect(rows(this, 'promo_pending:').length).to.equal(0);
      // A second join gives nothing again.
      await this.runHook('promo-join');
      expect(give.callCount).to.equal(1);
    },
  }),

  createModuleTest({
    name: 'admin create gives items from item:amount tokens',
    module: MODULE,
    now: NOW,
    permissions: BOTH,
    test: async function () {
      await ok(this, me(this), 'promo', '/promo create LOOT 0 0 0 ammo9mm:50 medkit');
      const give = this.client.stubs.gameserver.gameServerControllerGiveItem!;
      await ok(this, me(this), 'redeem', '/redeem loot');
      expect(give.callCount).to.equal(2);
      expect(give.secondCall.args[2]).to.deep.equal({ name: 'medkit', amount: 1, quality: '' });
      expect(balance(this, me(this))).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'create refuses bad input and money exploits',
    module: MODULE,
    now: NOW,
    permissions: BOTH,
    userConfig: { maxCurrencyPerCode: 1000, codes: [{ code: 'CFG', currency: 1 }] },
    test: async function () {
      const t = this;
      await fails(t, me(t), 'promo', '/promo create AB 10', 'A code is 3 to 32 letters, digits, - or _.');
      await fails(t, me(t), 'promo', '/promo create GOOD -5', 'The amount must be a whole number from 0 to 1000.');
      await fails(t, me(t), 'promo', '/promo create GOOD abc', 'The amount must be a whole number from 0 to 1000.');
      await fails(t, me(t), 'promo', '/promo create GOOD 1.5', 'The amount must be a whole number from 0 to 1000.');
      await fails(t, me(t), 'promo', '/promo create GOOD 1001', 'The amount must be a whole number from 0 to 1000.');
      await fails(t, me(t), 'promo', '/promo create GOOD 0', 'Give the code a currency amount, items, or both.');
      await fails(t, me(t), 'promo', '/promo create GOOD 5 -1', 'Max uses must be a whole number (0 = no limit).');
      await fails(t, me(t), 'promo', '/promo create GOOD 5 0 x', 'Days must be a whole number from 0 to 3650 (0 = never expires).');
      await fails(t, me(t), 'promo', '/promo create GOOD 5 0 0 gun:0', 'Item "gun:0": the amount must be a whole number from 1 to 100000.');
      await fails(t, me(t), 'promo', '/promo create cfg 5', 'Code CFG is defined in the module config. Pick another name.');
      await ok(t, me(t), 'promo', '/promo create GOOD 5');
      await fails(t, me(t), 'promo', '/promo create good 9', 'Code GOOD already exists. Delete it first with /promo delete GOOD.');
      await fails(t, me(t), 'promo', '/promo delete CFG', 'Code CFG is defined in the module config. Remove it there, or use /promo disable CFG.');
      await fails(t, me(t), 'promo', '/promo create', 'Usage: /promo create <CODE> <amount> [maxUses] [days] [item:amount ...] (0 = no limit / never expires)');
    },
  }),

  createModuleTest({
    name: 'a config code above the cap is refused, nothing is paid',
    module: MODULE,
    now: NOW,
    permissions: REDEEM,
    userConfig: { maxCurrencyPerCode: 100, codes: [{ code: 'BIG', currency: 5000 }, { code: 'EMPTY' }] },
    test: async function () {
      await fails(this, me(this), 'redeem', '/redeem BIG', 'Code BIG is not set up correctly. Please tell an admin.');
      await fails(this, me(this), 'redeem', '/redeem EMPTY', 'Code EMPTY is not set up correctly. Please tell an admin.');
      expect(balance(this, me(this))).to.equal(0);
      expect(rows(this, 'promo_claim:').length).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'permissions: redeem and manage are checked',
    module: MODULE,
    now: NOW,
    permissions: [],
    userConfig: { codes: [{ code: 'FREE', currency: 5 }] },
    test: async function () {
      await fails(this, me(this), 'redeem', '/redeem FREE', 'You are not allowed to redeem promo codes on this server.');
      await fails(this, me(this), 'promo', '/promo list', 'You are not allowed to manage promo codes.');
      expect(balance(this, me(this))).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'list, info and log show codes, uses left and who redeemed',
    module: MODULE,
    now: NOW,
    permissions: BOTH,
    otherPlayers: twoPlayers,
    userConfig: { codes: [{ code: 'XMAS', currency: 100, maxUses: 5, expiresOn: '2026-12-31' }] },
    test: async function () {
      await ok(this, me(this), 'promo', '/promo create SORRY 50 0 2');
      await ok(this, other(this, 0), 'redeem', '/redeem XMAS');
      await ok(this, me(this), 'promo', '/promo disable sorry');
      this.client.messages.length = 0;
      await ok(this, me(this), 'promo', '/promo list');
      await ok(this, me(this), 'promo', '/promo info xmas');
      await ok(this, me(this), 'promo', '/promo log');
      expect(pmsOf(this, me(this))).to.deep.equal([
        'Promo codes (2):',
        'SORRY: 50 test coin. 0 used, no limit, DISABLED.',
        'XMAS (config): 100 test coin. 4/5 uses left, expires in 27d 12h.',
        'XMAS (config): 100 test coin.',
        '4/5 uses left, expires in 27d 12h.',
        'Redeemed by 1 player(s), newest first: Bob.',
        'Last 1 of 1 redemptions:',
        '2026-12-04 12:00 UTC: Bob redeemed XMAS, 100 test coin.',
      ]);
    },
  }),

  createModuleTest({
    name: 'installs with an empty config and shows help',
    module: MODULE,
    now: NOW,
    permissions: BOTH,
    test: async function () {
      await ok(this, me(this), 'promo', '/promo');
      expect(pmsOf(this, me(this)).length).to.equal(3);
      await ok(this, me(this), 'promo', '/promo list');
      expect(pmsOf(this, me(this)).at(-1)).to.equal('No promo codes yet. Make one with /promo create <CODE> <amount>.');
    },
  }),
];

describe('promo-codes', () => {
  for (const t of tests) t.run();
});
