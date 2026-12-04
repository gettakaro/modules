import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest } from '@takaro/module-test';
import type { ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);

// Dec 4 2026 12:00 UTC: the 30-day block ends Jan 2 2027 00:00 UTC, 28d 12h later.
const NOW = new Date('2026-12-04T12:00:00.000Z');
const ECONOMY = { economyEnabled: 'true' };
const VIP = [{ permission: 'ROLE_PERKS_TIER', count: 1 }];
const VIP_PLUS = [{ permission: 'ROLE_PERKS_TIER', count: 2 }];
const KIT_KEY = 'perks_kit_p30_693';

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
      expect(this.pms()).to.deep.equal(['You claimed your VIP+ kit: 1500 test coin.', 'Next kit in 28d 12h.']);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(1500);
      const second = await this.runCommand('perkkit');
      expect(second.success).to.be.false;
      expect(this.userError(second)).to.equal('You already claimed your VIP+ kit. Next kit in 28d 12h.');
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
        value: '1',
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
      expect(this.pms()).to.include('Next kit in 28d 12h.');
    },
  }),

  createModuleTest({
    name: 'failed currency releases the claim; retry pays once',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    test: async function () {
      const add = this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!;
      add.onFirstCall().rejects(new Error('Request failed with status code 500'));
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
    name: 'kit with items: failed item is kept and delivered on the next join',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    userConfig: { tiers: ITEM_TIERS },
    test: async function () {
      const give = this.client.stubs.gameserver.gameServerControllerGiveItem!;
      give.onFirstCall().rejects(new Error('Request failed with status code 500'));
      const result = await this.runCommand('perkkit');
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(100);
      expect(this.pms()).to.deep.equal([
        'You claimed your Supporter kit: 100 test coin, 2x item-medkit.',
        'Could not give 2x item-medkit right now. You get them the next time you join.',
        'Next kit in 28d 12h.',
      ]);
      expect(pendingRows(this)).to.have.length(1);

      const hook = await this.runHook('perks-connect', { eventType: 'player-connected' as never });
      expect(hook.success, JSON.stringify(hook.logs)).to.be.true;
      expect(pendingRows(this)).to.have.length(0);
      expect(give.callCount).to.equal(2);
      expect(give.secondCall.args[2]).to.deep.equal({ name: 'item-medkit', amount: 2, quality: '' });
    },
  }),

  createModuleTest({
    name: 'items-only kit where every item fails releases the claim',
    module: MODULE,
    now: NOW,
    settings: ECONOMY,
    permissions: VIP,
    userConfig: { tiers: [{ ...ITEM_TIERS[0], kitCurrency: 0 }] },
    test: async function () {
      const give = this.client.stubs.gameserver.gameServerControllerGiveItem!;
      give.rejects(new Error('Request failed with status code 500'));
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
      expect(exec.callCount).to.equal(2);
      expect(exec.firstCall.args[1]).to.deep.equal({ command: `buffplayer ${this.pog.gameId} buffVip` });
      expect(exec.secondCall.args[1]).to.deep.equal({ command: 'say "Limonkick" 76561198000000001' });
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
];

describe('role-perks', () => {
  for (const t of tests) t.run();
});
