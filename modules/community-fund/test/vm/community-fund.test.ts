import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const CONFIG = { fundThreshold: 1000, minimumContribution: 1, completionMessage: 'Goal {threshold} reached!' };

const pot = (t: ModuleTest) => t.variables.all.find((r) => r.key === 'fund_total')?.value;
const cycle = (t: ModuleTest) => t.variables.all.find((r) => r.key === 'fund_cycle')?.value;
const bal = (t: ModuleTest) => t.currency.balanceOf(t.pog.playerId);
const broadcasts = (t: ModuleTest) => t.messages.filter((m: any) => m.recipientGameId === undefined).map((m) => m.message);
function seed(t: ModuleTest, key: string, value: string) {
  t.variables.insert({ key, value, gameServerId: t.gameServerId, moduleId: t.moduleId });
}
async function ok(t: ModuleTest, name: string, args: Record<string, number> = {}) {
  const r = await t.runCommand(name, args);
  expect(r.success, `${name}: ${t.userError(r) ?? JSON.stringify(r.logs)}`).to.be.true;
  return r;
}

const BASE = { module: MODULE, userConfig: CONFIG, currency: 5000, player: { name: 'Ann' } };

const tests = [
  createModuleTest({
    ...BASE,
    name: '/fund takes the money and adds it to the pot',
    test: async function () {
      await ok(this, 'fund-contribute', { amount: 200 });
      expect(bal(this)).to.equal(4800);
      expect(pot(this)).to.equal('200');
      expect(this.pms()).to.deep.equal(['You contributed 200 to the community fund. Current total: 200/1000 (20%).']);
      expect(broadcasts(this)).to.deep.equal(['Ann contributed 200 to the community fund! Total: 200/1000 (20%)']);
    },
  }),

  createModuleTest({
    ...BASE,
    name: '/fund never rewrites the pot, so an outside payment (wealth-tax) is kept',
    test: async function () {
      seed(this, 'fund_total', '500');
      // An outside module adds to the pot at the same moment as the /fund.
      await Promise.all([
        ok(this, 'fund-contribute', { amount: 100 }),
        this.client.stubs.variable.variableControllerIncrement!({
          key: 'fund_total',
          amount: 300,
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
        }),
      ]);
      expect(pot(this)).to.equal('900');
      expect(this.client.stubs.variable.variableControllerUpdate!.called).to.be.false;
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'three /fund at once all count',
    test: async function () {
      await Promise.all([1, 2, 3].map(() => ok(this, 'fund-contribute', { amount: 100 })));
      expect(pot(this)).to.equal('300');
      expect(bal(this)).to.equal(4700);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'reaching the goal completes one round, carries the rest over and runs the commands',
    userConfig: { ...CONFIG, completionCommands: ['say done'] },
    test: async function () {
      seed(this, 'fund_total', '900');
      await ok(this, 'fund-contribute', { amount: 200 });
      expect(pot(this)).to.equal('100');
      expect(cycle(this)).to.equal('1');
      expect(this.pms()).to.deep.equal([
        'You contributed 200 to the community fund. The community fund goal has been met! A new round begins. (Round #1)',
      ]);
      expect(broadcasts(this)).to.deep.equal(['Goal 1000 reached!']);
      expect(this.client.stubs.gameserver.gameServerControllerExecuteCommand!.callCount).to.equal(1);
      const last = JSON.parse(this.variables.all.find((r) => r.key === 'fund_last_completion')!.value);
      expect(last).to.include({ cycle: 1, triggerPlayer: 'Ann' });
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a pot filled from outside completes every full round on /fundstatus, once',
    test: async function () {
      seed(this, 'fund_total', '2500');
      seed(this, 'fund_cycle', '3');
      await ok(this, 'fund-status');
      await ok(this, 'fund-status');
      expect(pot(this)).to.equal('500');
      expect(cycle(this)).to.equal('5');
      expect(broadcasts(this)).to.deep.equal(['Goal 1000 reached!', 'Goal 1000 reached!']);
      expect(this.pms()[1]).to.contain('Community Fund: 500/1000 (50%) — Round #5');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'commands at once never complete the same round twice',
    test: async function () {
      seed(this, 'fund_total', '1500');
      await Promise.all([ok(this, 'fund-status'), ok(this, 'fund-status'), ok(this, 'fund-contribute', { amount: 1 })]);
      expect(cycle(this)).to.equal('1');
      expect(pot(this)).to.equal('501');
      expect(broadcasts(this).filter((m) => m === 'Goal 1000 reached!')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'an old pot value that is not a whole number is repaired, not lost',
    test: async function () {
      seed(this, 'fund_total', '12.5');
      await ok(this, 'fund-contribute', { amount: 10 });
      expect(pot(this)).to.equal('22');
    },
  }),

  createModuleTest({
    ...BASE,
    name: '/fund with too little money takes nothing',
    currency: 50,
    test: async function () {
      const r = await this.runCommand('fund-contribute', { amount: 100 });
      expect(r.success).to.be.false;
      expect(this.userError(r)).to.equal("You don't have enough currency. You have 50 but tried to contribute 100.");
      expect(bal(this)).to.equal(50);
      expect(pot(this)).to.equal(undefined);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'when the pot clearly refuses the money (4xx) the player is refunded',
    setup: function () {
      this.client.stubs.variable.variableControllerIncrement?.callsFake(async () => {
        throw Object.assign(new Error('Request failed with status code 403'), { status: 403 });
      });
    },
    test: async function () {
      const r = await this.runCommand('fund-contribute', { amount: 100 });
      expect(r.success).to.be.false;
      expect(this.userError(r)).to.equal('The community fund could not take your contribution right now. You were refunded.');
      expect(bal(this)).to.equal(5000);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'an unclear pot add (5xx) is not refunded, so money is never created',
    setup: function () {
      this.client.stubs.variable.variableControllerIncrement?.callsFake(async () => {
        throw Object.assign(new Error('Request failed with status code 504'), { status: 504 });
      });
    },
    test: async function () {
      const r = await this.runCommand('fund-contribute', { amount: 100 });
      expect(r.success).to.be.false;
      expect(this.userError(r)).to.equal('Your 100 was taken, but the fund did not confirm it. Please ask an admin to check.');
      expect(bal(this)).to.equal(4900);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a decimal goal is used as a whole number and rounds still complete',
    userConfig: { ...CONFIG, fundThreshold: 1000.5 },
    test: async function () {
      seed(this, 'fund_total', '950');
      await ok(this, 'fund-contribute', { amount: 100 });
      expect(pot(this)).to.equal('50');
      expect(cycle(this)).to.equal('1');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a failing round counter still completes the round and the contribution stands',
    setup: function () {
      const store = this.variables as any;
      const t = this;
      this.client.stubs.variable.variableControllerIncrement?.callsFake(async (input: any) => {
        if (input.key === 'fund_cycle') throw Object.assign(new Error('Request failed with status code 500'), { status: 500 });
        return { data: { data: store.increment(input, t.spec.now) } } as any;
      });
    },
    test: async function () {
      seed(this, 'fund_total', '900');
      await ok(this, 'fund-contribute', { amount: 200 });
      expect(pot(this)).to.equal('100');
      expect(bal(this)).to.equal(4800);
      expect(broadcasts(this)).to.deep.equal(['Goal 1000 reached!']);
      expect(this.pms()).to.deep.equal(['You contributed 200 to the community fund. The community fund goal has been met! A new round begins.']);
    },
  }),
  createModuleTest({
    ...BASE,
    name: 'an unclear money-take (5xx) adds nothing to the pot and tells the player to ask an admin',
    setup: function () {
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerDeductCurrency?.callsFake(async () => {
        throw new Error('Request failed with status code 504');
      });
    },
    test: async function () {
      const r = await this.runCommand('fund-contribute', { amount: 100 });
      expect(r.success).to.be.false;
      expect(this.userError(r)).to.equal('Your 100 may have been taken, but it did not reach the fund. Please ask an admin to check.');
      expect(pot(this)).to.equal(undefined);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a status code only in the error message still counts as a clear refusal (refund)',
    setup: function () {
      this.client.stubs.variable.variableControllerIncrement?.callsFake(async () => {
        throw new Error('Request failed with status code 400');
      });
    },
    test: async function () {
      const r = await this.runCommand('fund-contribute', { amount: 100 });
      expect(r.success).to.be.false;
      expect(bal(this)).to.equal(5000);
    },
  }),
];

describe('community-fund', () => {
  for (const t of tests) t.run();
});
