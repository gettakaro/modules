import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest } from '@takaro/module-test';
import type { ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);

const NOW = new Date('2026-12-04T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ECONOMY = { economyEnabled: 'true' };
const VIP = [{ permission: 'ROLE_PERKS_TIER', count: 1 }];
const VIP_PLUS = [{ permission: 'ROLE_PERKS_TIER', count: 2 }];
const KIT_KEY = 'perks_kit_claim';
const claimedDaysAgo = (days: number) => String(NOW.getTime() - days * DAY);

const ITEM_TIERS = [
  {
    tier: 1,
    name: 'Supporter',
    kitCurrency: 100,
    kitItems: [{ item: 'item-medkit', amount: 2, quality: '' }],
    kitPeriodDays: 30,
    joinCommands: ['buffplayer {gameId} buffVip', 'say "{player}" {steamId}'],
    joinMessage: 'Hi {tierName} {player}',
    perksText: 'Reserved slot',
  },
];

const broadcasts = (t: ModuleTest) => t.messages.filter((m) => m.recipientGameId === undefined).map((m) => m.message);
const pmsTo = (t: ModuleTest, gameId: string) => t.messages.filter((m) => m.recipientGameId === gameId).map((m) => m.message);
const kitRows = (t: ModuleTest) => t.variables.all.filter((v) => v.key.startsWith('perks_kit_'));
const pendingRows = (t: ModuleTest) => t.variables.all.filter((v) => v.key.startsWith('perks_pending_'));

const tests = [
  createModuleTest({
    name: 'perks without the permission shows the no-perks message',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: [],
    test: async function () {
      const result = await this.runCommand('perks');
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.pms()).to.deep.equal(['You have no supporter perks on this server.']);
    },
  }),

  createModuleTest({
    name: 'perkkit without the permission is refused and pays nothing',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: [],
    test: async function () {
      const result = await this.runCommand('perkkit');
      expect(result.success).to.be.false;
      expect(this.userError(result)).to.equal('You have no supporter perks on this server.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
      expect(kitRows(this)).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'default config: VIP (count 1) sees tier, kit and that it is ready',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    test: async function () {
      const result = await this.runCommand('perks');
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'Your perks: VIP (tier 1).',
        'Kit every 30 days: 500 test coin.',
        'Your kit is ready: type /perkkit to claim it.',
      ]);
    },
  }),

  createModuleTest({
    name: 'permission without a count is tier 1',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: [{ permission: 'ROLE_PERKS_TIER' }],
    test: async function () {
      await this.runCommand('perkkit');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(500);
    },
  }),

  createModuleTest({
    name: 'VIP+ (count 2) claims the tier 2 kit once, then sees the wait',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP_PLUS,
    test: async function () {
      const first = await this.runCommand('perkkit');
      expect(first.success, JSON.stringify(first.logs)).to.be.true;
      expect(this.pms()).to.deep.equal(['You claimed your VIP+ kit: 1500 test coin.', 'Next kit in 30d.']);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(1500);
      const second = await this.runCommand('perkkit');
      expect(second.success).to.be.false;
      expect(this.userError(second)).to.equal('You already claimed your VIP+ kit. Next kit in 30d.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(1500);
    },
  }),

  createModuleTest({
    name: 'count above the highest tier gets the highest tier',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: [{ permission: 'ROLE_PERKS_TIER', count: 7 }],
    test: async function () {
      await this.runCommand('perkkit');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(1500);
    },
  }),

  createModuleTest({
    name: 'parallel perkkit pays once',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    test: async function () {
      const results = await Promise.all([1, 2, 3, 4, 5].map(() => this.runCommand('perkkit')));
      expect(results.filter((r) => r.success).length).to.equal(1);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(500);
      expect(kitRows(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    name: 'upgrade to a tier with the same period cannot claim twice in one period',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP_PLUS,
    variables: [],
    setup: function () {
      this.variables.insert({
        key: KIT_KEY,
        value: claimedDaysAgo(1),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
        playerId: this.pog.playerId,
      });
    },
    test: async function () {
      const result = await this.runCommand('perkkit');
      expect(result.success).to.be.false;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
      await this.runCommand('perks');
      expect(this.pms()).to.include('Next kit in 29d.');
    },
  }),

  createModuleTest({
    name: 'refused currency (4xx) releases the claim; retry pays once',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    test: async function () {
      const add = this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!;
      add.onFirstCall().rejects(new Error('Request failed with status code 400'));
      const first = await this.runCommand('perkkit');
      expect(first.success).to.be.false;
      expect(this.userError(first)).to.equal('Your kit could not be given, nothing was taken. Please try again in a moment.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
      expect(kitRows(this)).to.have.length(0);
      const second = await this.runCommand('perkkit');
      expect(second.success, JSON.stringify(second.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(500);
      const third = await this.runCommand('perkkit');
      expect(third.success).to.be.false;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(500);
    },
  }),

  createModuleTest({
    name: 'currency timeout keeps the claim: never paid twice, items still given',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    userConfig: { tiers: ITEM_TIERS },
    test: async function () {
      const add = this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!;
      // The call times out but the payment lands; the player spends coins before the re-read.
      add.onFirstCall().callsFake(async (_gs: string, playerId: string, body?: { currency: number }) => {
        this.currency.add(playerId, (body?.currency ?? 0) - 60);
        throw new Error('timeout of 30000ms exceeded');
      });
      const first = await this.runCommand('perkkit');
      expect(first.success, JSON.stringify(first.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'You claimed your Supporter kit: 2x item-medkit.',
        'Paying 100 test coin may have failed. Check your balance and tell an admin if it is missing.',
        'Next kit in 30d.',
      ]);
      expect(kitRows(this)).to.have.length(1);
      const second = await this.runCommand('perkkit');
      expect(second.success).to.be.false;
      expect(add.callCount).to.equal(1);
      expect(this.client.stubs.gameserver.gameServerControllerGiveItem!.callCount).to.equal(1);
    },
  }),

  createModuleTest({
    name: 'item timeout is never given again: claim kept, nothing queued',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    userConfig: { tiers: [{ ...ITEM_TIERS[0], kitCurrency: 0 }] },
    test: async function () {
      const give = this.client.stubs.gameserver.gameServerControllerGiveItem!;
      give.rejects(new Error('Request failed with status code 504'));
      const result = await this.runCommand('perkkit');
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.pms()).to.include('Giving 2x item-medkit may have failed. Please tell an admin if it is missing.');
      expect(kitRows(this)).to.have.length(1);
      expect(pendingRows(this)).to.have.length(0);
      const second = await this.runCommand('perkkit');
      expect(second.success).to.be.false;
      expect(give.callCount).to.equal(1);
    },
  }),

  createModuleTest({
    name: 'economy off: currency-only kit is not offered',
    module: MODULE,
    now: NOW,
    settings: { economyEnabled: 'false' },
    permissions: VIP,
    test: async function () {
      const result = await this.runCommand('perkkit');
      expect(result.success).to.be.false;
      expect(this.userError(result)).to.equal('Your tier VIP has no kit on this server.');
      expect(kitRows(this)).to.have.length(0);
      await this.runCommand('perks');
      expect(this.pms()).to.deep.equal(['Your perks: VIP (tier 1).']);
    },
  }),

  createModuleTest({
    name: 'kit with items: refused item is kept, join reminds, next perkkit delivers it once',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    userConfig: { tiers: ITEM_TIERS },
    test: async function () {
      const give = this.client.stubs.gameserver.gameServerControllerGiveItem!;
      give.onFirstCall().rejects(new Error('Request failed with status code 400'));
      const result = await this.runCommand('perkkit');
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(100);
      expect(this.pms()).to.deep.equal([
        'You claimed your Supporter kit: 100 test coin.',
        'Could not give 2x item-medkit right now. Type /perkkit again later to get them.',
        'Next kit in 30d.',
      ]);
      expect(pendingRows(this)).to.have.length(1);

      const hook = await this.runHook('perks-connect', { eventType: 'player-connected' as never });
      expect(hook.success, JSON.stringify(hook.logs)).to.be.true;
      expect(give.callCount).to.equal(1);
      expect(pmsTo(this, this.pog.gameId)).to.include('You have kit items waiting: type /perkkit to get them.');

      const results = await Promise.all([1, 2, 3].map(() => this.runCommand('perkkit')));
      expect(results.every((r) => r.success === false || r.success === true)).to.be.true;
      expect(pendingRows(this)).to.have.length(0);
      expect(give.callCount).to.equal(2);
      expect(give.secondCall.args[2]).to.deep.equal({ name: 'item-medkit', amount: 2, quality: '' });
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(100);
      expect(this.pms()).to.include('You received your kept kit items: 2x item-medkit.');
    },
  }),

  createModuleTest({
    name: 'items-only kit where every item is refused releases the claim',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    userConfig: { tiers: [{ ...ITEM_TIERS[0], kitCurrency: 0 }] },
    test: async function () {
      const give = this.client.stubs.gameserver.gameServerControllerGiveItem!;
      give.rejects(new Error('Request failed with status code 400'));
      const result = await this.runCommand('perkkit');
      expect(result.success).to.be.false;
      expect(this.userError(result)).to.equal('Your kit items could not be given, nothing was taken. Please try again in a moment.');
      expect(kitRows(this)).to.have.length(0);
      expect(pendingRows(this)).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'join: runs commands with safe placeholders, welcome line and kit reminder',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    player: { name: 'Li"mon;kick', steamId: '76561198000000001' },
    userConfig: { tiers: ITEM_TIERS, announceJoins: true },
    test: async function () {
      const result = await this.runHook('perks-connect', { eventType: 'player-connected' as never });
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      const exec = this.client.stubs.gameserver.gameServerControllerExecuteCommand!;
      // The name has a quote and a ; so the {player} command is skipped.
      expect(exec.callCount).to.equal(1);
      expect(exec.firstCall.args[1]).to.deep.equal({ command: `buffplayer ${this.pog.gameId} buffVip` });
      expect(pmsTo(this, this.pog.gameId)).to.deep.equal([
        'Hi Supporter Li"mon;kick',
        'Your Supporter kit is ready: type /perkkit to claim it.',
      ]);
      expect(broadcasts(this)).to.deep.equal(['Supporter Li"mon;kick joined the server.']);
    },
  }),

  createModuleTest({
    name: 'join: command with an empty placeholder is skipped, failing console does not break the hook',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    userConfig: { tiers: ITEM_TIERS, remindKitOnJoin: false },
    test: async function () {
      const exec = this.client.stubs.gameserver.gameServerControllerExecuteCommand!;
      exec.rejects(new Error('Request failed with status code 400'));
      const result = await this.runHook('perks-connect', { eventType: 'player-connected' as never });
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      // The player has no steamId, so the second command is skipped.
      expect(exec.callCount).to.equal(1);
      expect(pmsTo(this, this.pog.gameId)).to.deep.equal(['Hi Supporter ' + this.player.name]);
      expect(broadcasts(this)).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'join with default config: no console commands, welcome and reminder only',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    test: async function () {
      const result = await this.runHook('perks-connect', { eventType: 'player-connected' as never });
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.client.stubs.gameserver.gameServerControllerExecuteCommand!.callCount).to.equal(0);
      expect(pmsTo(this, this.pog.gameId)).to.deep.equal([
        `Welcome back, VIP ${this.player.name}! Type /perks to see your perks.`,
        'Your VIP kit is ready: type /perkkit to claim it.',
      ]);
      expect(broadcasts(this)).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'join without a tier does nothing',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: [],
    userConfig: { tiers: ITEM_TIERS, announceJoins: true },
    test: async function () {
      const result = await this.runHook('perks-connect', { eventType: 'player-connected' as never });
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.client.stubs.gameserver.gameServerControllerExecuteCommand!.callCount).to.equal(0);
      expect(this.messages).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'perks shows extra perks text and item names',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    userConfig: { tiers: ITEM_TIERS },
    test: async function () {
      const result = await this.runCommand('perks');
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'Your perks: Supporter (tier 1).',
        'Kit every 30 days: 100 test coin, 2x item-medkit.',
        'Your kit is ready: type /perkkit to claim it.',
        'Also: Reserved slot',
      ]);
    },
  }),

  createModuleTest({
    name: 'tier without a kit: nothing to claim; a duplicate tier row is ignored',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    userConfig: { tiers: [{ tier: 1, name: 'X', kitCurrency: 0 }, { tier: 1, name: 'Y', kitCurrency: 999 }] },
    test: async function () {
      const result = await this.runCommand('perkkit');
      expect(result.success).to.be.false;
      expect(this.userError(result)).to.equal('Your tier X has no kit on this server.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'rolling period: claimed 29 days ago is refused, 30 days ago pays once and resets the period',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    setup: function () {
      this.variables.insert({
        key: KIT_KEY,
        value: claimedDaysAgo(29),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
        playerId: this.pog.playerId,
      });
    },
    test: async function () {
      const early = await this.runCommand('perkkit');
      expect(early.success).to.be.false;
      expect(this.userError(early)).to.equal('You already claimed your VIP kit. Next kit in 1d.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);

      kitRows(this)[0]!.value = claimedDaysAgo(30);
      const results = await Promise.all([1, 2, 3, 4, 5].map(() => this.runCommand('perkkit')));
      expect(results.filter((r) => r.success).length).to.equal(1);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(500);
      expect(kitRows(this)).to.have.length(1);
      expect(kitRows(this)[0]!.value).to.equal(String(NOW.getTime()));
    },
  }),

  createModuleTest({
    name: 'downgrade to a tier with a longer period cannot claim again early',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    userConfig: {
      tiers: [
        { tier: 1, name: 'VIP', kitCurrency: 500, kitPeriodDays: 30 },
        { tier: 2, name: 'VIP+', kitCurrency: 1500, kitPeriodDays: 7 },
      ],
    },
    setup: function () {
      // Claimed as VIP+ (7 days) 3 days ago, now VIP (30 days).
      this.variables.insert({
        key: KIT_KEY,
        value: claimedDaysAgo(3),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
        playerId: this.pog.playerId,
      });
    },
    test: async function () {
      const result = await this.runCommand('perkkit');
      expect(result.success).to.be.false;
      expect(this.userError(result)).to.equal('You already claimed your VIP kit. Next kit in 27d.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'join: a player name with spaces is not put into console commands',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    player: { name: 'Bob 999999', steamId: '76561198000000001' },
    userConfig: { tiers: [{ ...ITEM_TIERS[0], joinCommands: ['givemoney {player} 10', 'buffplayer {gameId} buffVip'] }] },
    test: async function () {
      const result = await this.runHook('perks-connect', { eventType: 'player-connected' as never });
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      const exec = this.client.stubs.gameserver.gameServerControllerExecuteCommand!;
      expect(exec.callCount).to.equal(1);
      expect(exec.firstCall.args[1]).to.deep.equal({ command: `buffplayer ${this.pog.gameId} buffVip` });
    },
  }),
];

describe('role-perks', () => {
  for (const t of tests) t.run();
});
