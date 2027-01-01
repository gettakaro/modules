import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const FUND = new URL('../../../community-fund/', import.meta.url);
const ECONOMY_ON = { economyEnabled: 'true' };
// Sunday 2026-12-13 18:05 UTC: five minutes after the default tax moment (Sunday 18:00).
const RUN = new Date('2026-12-13T18:05:00.000Z');
const NONE: Array<{ permission: string }> = [];
const EXEMPT = [{ permission: 'WEALTH_TAX_EXEMPT' }];
const MANAGE = [{ permission: 'WEALTH_TAX_MANAGE' }];

const rows = (t: ModuleTest, key: string) => t.variables.all.filter((r) => r.key === key);
const rowsLike = (t: ModuleTest, prefix: string) => t.variables.all.filter((r) => r.key.startsWith(prefix));
const bal = (t: ModuleTest, who: { pog: { playerId: string } }) => t.currency.balanceOf(who.pog.playerId);
const broadcasts = (t: ModuleTest) => t.messages.filter((m: any) => m.recipientGameId === undefined).map((m) => m.message);
const pmsOf = (t: ModuleTest, who: { pog: { gameId: string } }) => t.client.pmsTo(who.pog.gameId);
const me = (t: ModuleTest) => ({ player: t.player, pog: t.pog });

/** Marks a tax moment as seen coming, as an earlier tick before it would have. */
function arm(t: ModuleTest, moment: string) {
  const key = `wt_armed:${moment}`;
  if (rows(t, key).length) return;
  t.variables.insert({ key, value: '1', gameServerId: t.gameServerId, moduleId: t.moduleId });
}

/** The latest Sunday 18:00 UTC (the default tax moment) at or before `now`. */
function lastSunday18(now: Date) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 18));
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  if (d.getTime() > now.getTime()) d.setUTCDate(d.getUTCDate() - 7);
  return d.toISOString();
}

/** One cron tick. The current tax moment is armed first unless `moment` is null. */
async function tick(t: ModuleTest, moment: string | null = lastSunday18(t.spec.now ?? RUN)) {
  if (moment) arm(t, moment);
  const r = await t.runCronJob('wealth-tax-tick');
  expect(r.success, JSON.stringify(r.logs)).to.be.true;
  return r;
}

async function fundModuleId(t: ModuleTest) {
  const res = await t.client.stubs.module.moduleInstallationsControllerGetInstalledModules!({});
  const inst = res.data.data.find((i: { module: { name: string } }) => i.module.name === 'community-fund');
  if (!inst) throw new Error('community-fund not installed in test');
  return inst.moduleId;
}

// Ann (acting, 25,000) pays 300. Bob (9,000) is below the threshold. Cid (400,000) hits the cap of 5,000.
// Dee (50,000) is exempt.
const BASE = {
  module: MODULE,
  settings: ECONOMY_ON,
  now: RUN,
  permissions: NONE,
  player: { name: 'Ann' },
  currency: 25000,
  otherPlayers: [
    { name: 'Bob', currency: 9000, permissions: NONE },
    { name: 'Cid', currency: 400000, permissions: NONE },
    { name: 'Dee', currency: 50000, permissions: EXEMPT },
  ],
};
const bob = (t: ModuleTest) => t.otherPlayers[0]!;
const cid = (t: ModuleTest) => t.otherPlayers[1]!;
const dee = (t: ModuleTest) => t.otherPlayers[2]!;

const tests = [
  // ---------------- the weekly run ----------------
  createModuleTest({
    ...BASE,
    name: 'the run taxes the part above the threshold, caps it, skips the poor and the exempt, and burns it',
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
      expect(bal(this, bob(this))).to.equal(9000);
      expect(bal(this, cid(this))).to.equal(395000);
      expect(bal(this, dee(this))).to.equal(50000);
      expect(this.pms()).to.deep.equal([
        'Wealth tax: 300 test coin taken (2% of your test coin above 10,000). It was removed from the economy. You now have 24,700.',
      ]);
      expect(pmsOf(this, cid(this))).to.deep.equal([
        'Wealth tax: 5,000 test coin taken (2% of your test coin above 10,000). It was removed from the economy. You now have 395,000.',
      ]);
      expect(pmsOf(this, bob(this))).to.deep.equal([]);
      expect(pmsOf(this, dee(this))).to.deep.equal([]);
      expect(broadcasts(this)).to.deep.equal([
        'Weekly wealth tax: 5,300 test coin collected from 2 players. It was removed from the economy.',
      ]);
      const last = JSON.parse(rows(this, 'wt_last_run')[0]!.value);
      expect(last).to.include({ week: '2026-W50', total: 5300, count: 2, destination: 'burn', fellBack: false, unclear: 0 });
      expect(rows(this, 'wt_run_lock')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a second tick in the same week takes nothing and announces nothing',
    test: async function () {
      await tick(this);
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
      expect(bal(this, cid(this))).to.equal(395000);
      expect(broadcasts(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'two overlapping ticks tax every player exactly once',
    test: async function () {
      arm(this, '2026-12-13T18:00:00.000Z');
      await Promise.all([this.runCronJob('wealth-tax-tick'), this.runCronJob('wealth-tax-tick'), this.runCronJob('wealth-tax-tick')]);
      expect(bal(this, me(this))).to.equal(24700);
      expect(bal(this, cid(this))).to.equal(395000);
      expect(this.pms()).to.have.length(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'even with the run lock and done marker gone, the per-player gate stops a second tax this week',
    test: async function () {
      await tick(this);
      for (const r of [...rowsLike(this, 'wt_done:'), ...rows(this, 'wt_run_lock')]) this.variables.delete(r.id, RUN);
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
      expect(bal(this, cid(this))).to.equal(395000);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'installing the module (or moving the tax day) just after the moment taxes nobody by surprise',
    test: async function () {
      await tick(this, null);
      expect(bal(this, me(this))).to.equal(25000);
      expect(this.messages).to.have.length(0);
      // The next moment is armed now, so next week runs with its warning first.
      expect(rows(this, 'wt_armed:2026-12-20T18:00:00.000Z')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'nothing happens before the tax moment',
    now: new Date('2026-12-13T17:55:00.000Z'),
    userConfig: { warnHoursBefore: 0 },
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(25000);
      expect(this.messages).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a missed run is caught up within 24 hours, not later',
    now: new Date('2026-12-14T18:30:00.000Z'),
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(25000);
      expect(this.messages).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a missed run is caught up 23 hours late',
    now: new Date('2026-12-14T17:00:00.000Z'),
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'moving the tax day never taxes twice within 6 days',
    now: new Date('2026-12-14T18:05:00.000Z'),
    userConfig: { taxDay: 'Monday' },
    variables: [{ key: 'wt_schedule', value: JSON.stringify({ week: '2026-W50', moment: '2026-12-12T18:00:00.000Z' }) }],
    setup: function () {
      for (const r of this.variables.all) r.moduleId = this.moduleId;
      for (const r of this.variables.all) r.gameServerId = this.gameServerId;
    },
    test: async function () {
      await tick(this, '2026-12-14T18:00:00.000Z');
      expect(bal(this, me(this))).to.equal(25000);
      expect(bal(this, cid(this))).to.equal(400000);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'the next week taxes again (last week\'s gate does not block it)',
    now: new Date('2026-12-20T18:05:00.000Z'),
    setup: function () {
      const scope = { gameServerId: this.gameServerId, moduleId: this.moduleId };
      this.variables.insert({ key: 'wt_schedule', value: JSON.stringify({ week: '2026-W50', moment: '2026-12-13T18:00:00.000Z' }), ...scope });
      this.variables.insert({ key: 'wt_done:2026-W50', value: '1', ...scope });
      this.variables.insert({ key: 'wt_taxed:2026-W50', value: '1', playerId: this.pog.playerId, ...scope });
    },
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
      expect(rows(this, 'wt_taxed:2026-W51')).to.have.length(3); // Ann and Cid paid, exempt Dee marked handled
    },
  }),

  // ---------------- amounts ----------------
  createModuleTest({
    ...BASE,
    name: 'a tax below 1 takes nothing; rounding is always down',
    currency: 10049,
    otherPlayers: [{ name: 'Bob', currency: 10099, permissions: NONE }],
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(10049);
      expect(bal(this, bob(this))).to.equal(10098);
      expect(rowsLike(this, 'wt_taxed:')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'the highest rate with no cap never takes a balance below the threshold',
    userConfig: { ratePercent: 50, maxTaxPerPlayer: 0 },
    currency: 30001,
    otherPlayers: [],
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(20001);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'threshold 0 taxes every balance, rate 0 turns the tax off',
    userConfig: { threshold: 0, ratePercent: 1, maxTaxPerPlayer: 0 },
    currency: 500,
    otherPlayers: [],
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(495);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'rate 0 takes nothing',
    userConfig: { ratePercent: 0 },
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(25000);
      expect(this.messages).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'with the economy off nothing happens',
    settings: {},
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(25000);
      expect(this.variables.all.filter((r) => !r.key.startsWith('wt_armed:'))).to.have.length(0);
    },
  }),

  // ---------------- offline + inactive players ----------------
  createModuleTest({
    ...BASE,
    name: 'an offline player is taxed and told once on the next join',
    player: { name: 'Ann', online: false },
    userConfig: { activeWithinDays: 0 },
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
      expect(this.pms()).to.deep.equal([]);
      expect(rows(this, 'wt_notice')).to.have.length(1);
      let r = await this.runHook('wealth-tax-notice', { eventType: 'player-connected' });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      r = await this.runHook('wealth-tax-notice', { eventType: 'player-connected' });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'While you were away the weekly wealth tax took 300 test coin. It was removed from the economy. Type /wealthtax for details.',
      ]);
      expect(rows(this, 'wt_notice')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a player not seen for longer than activeWithinDays is skipped; recently seen is taxed',
    player: { name: 'Ann', online: false },
    otherPlayers: [{ name: 'Bob', currency: 25000, permissions: NONE, online: false }],
    setup: function () {
      (bob(this).pog as any).lastSeen = '2026-12-01T00:00:00.000Z';
    },
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(25000); // last seen 2024
      expect(bal(this, bob(this))).to.equal(24700); // last seen 12 days ago
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a join with no notice says nothing',
    test: async function () {
      const r = await this.runHook('wealth-tax-notice', { eventType: 'player-connected' });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([]);
    },
  }),

  // ---------------- community fund ----------------
  createModuleTest({
    ...BASE,
    name: 'communityFund adds the tax to the community-fund pot',
    userConfig: { destination: 'communityFund' },
    alsoInstalled: [{ module: FUND }],
    test: async function () {
      const fundId = await fundModuleId(this);
      this.variables.insert({ key: 'fund_total', value: JSON.stringify(1000), gameServerId: this.gameServerId, moduleId: fundId });
      await tick(this);
      expect(rows(this, 'fund_total')[0]!.value).to.equal('6300');
      expect(bal(this, me(this))).to.equal(24700);
      expect(this.pms()[0]).to.contain('It went to the community fund.');
      expect(broadcasts(this)).to.deep.equal([
        'Weekly wealth tax: 5,300 test coin collected from 2 players. It went to the community fund.',
      ]);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'communityFund starts the pot when the fund has none yet, and the fund module reads it',
    userConfig: { destination: 'communityFund' },
    alsoInstalled: [{ module: FUND }],
    test: async function () {
      const fundId = await fundModuleId(this);
      await tick(this);
      const pot = rows(this, 'fund_total')[0]!;
      expect(pot.moduleId).to.equal(fundId);
      expect(pot.playerId ?? null).to.equal(null);
      expect(Math.floor(JSON.parse(pot.value))).to.equal(5300);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'communityFund without the module installed burns the tax and says so',
    userConfig: { destination: 'communityFund' },
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
      expect(rows(this, 'fund_total')).to.have.length(0);
      expect(this.pms()[0]).to.contain('It was removed from the economy.');
      const last = JSON.parse(rows(this, 'wt_last_run')[0]!.value);
      expect(last).to.include({ destination: 'burn', fellBack: true });
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a refused fund credit is kept as owed; the money is still taken once',
    userConfig: { destination: 'communityFund' },
    alsoInstalled: [{ module: FUND }],
    test: async function () {
      const fundId = await fundModuleId(this);
      this.variables.insert({ key: 'fund_total', value: 'broken', gameServerId: this.gameServerId, moduleId: fundId });
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
      expect(bal(this, cid(this))).to.equal(395000);
      expect(rows(this, 'wt_fund_owed')[0]!.value).to.equal('5300');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'owed money is paid into the fund at the next run, once',
    userConfig: { destination: 'communityFund' },
    alsoInstalled: [{ module: FUND }],
    test: async function () {
      const fundId = await fundModuleId(this);
      this.variables.insert({ key: 'fund_total', value: '100', gameServerId: this.gameServerId, moduleId: fundId });
      this.variables.insert({ key: 'wt_fund_owed', value: '5300', gameServerId: this.gameServerId, moduleId: this.moduleId });
      await tick(this);
      await tick(this);
      // 100 + 5,300 owed + 5,300 this week
      expect(rows(this, 'fund_total')[0]!.value).to.equal('10700');
      expect(rows(this, 'wt_fund_owed')[0]!.value).to.equal('0');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'owed money is still paid into the fund after switching to burn',
    alsoInstalled: [{ module: FUND }],
    test: async function () {
      const fundId = await fundModuleId(this);
      this.variables.insert({ key: 'fund_total', value: '100', gameServerId: this.gameServerId, moduleId: fundId });
      this.variables.insert({ key: 'wt_fund_owed', value: '700', gameServerId: this.gameServerId, moduleId: this.moduleId });
      await tick(this);
      expect(rows(this, 'fund_total')[0]!.value).to.equal('800');
      expect(rows(this, 'wt_fund_owed')[0]!.value).to.equal('0');
      expect(bal(this, me(this))).to.equal(24700);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a fund credit with an unclear result is not owed again (never paid twice)',
    userConfig: { destination: 'communityFund' },
    alsoInstalled: [{ module: FUND }],
    otherPlayers: [],
    setup: function () {
      const t = this;
      const inc = this.client.stubs.variable.variableControllerIncrement!;
      const store = this.variables as any;
      inc.callsFake(async (input: any) => {
        if (input.key === 'fund_total') throw Object.assign(new Error('Request failed with status code 504'), { status: 504 });
        return { data: { data: store.increment(input, t.spec.now) } } as any;
      });
    },
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
      expect(rows(this, 'wt_fund_owed')).to.have.length(0);
    },
  }),

  // ---------------- failed deductions ----------------
  createModuleTest({
    ...BASE,
    name: 'a clearly refused deduction takes nothing and is retried at the next tick',
    otherPlayers: [],
    setup: function () {
      let first = true;
      const t = this;
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerDeductCurrency?.callsFake(async (_gs: string, playerId: string, input: any) => {
        if (first) {
          first = false;
          throw Object.assign(new Error('Request failed with status code 400'), { status: 400 });
        }
        const next = t.currency.deduct(playerId, input.currency);
        (t.pog as any).currency = next;
        return { data: { data: { currency: next } } } as any;
      });
    },
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(25000);
      expect(rowsLike(this, 'wt_taxed:')).to.have.length(0);
      expect(rowsLike(this, 'wt_done:')).to.have.length(0);
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
      expect(rowsLike(this, 'wt_done:')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'an unclear deduction (5xx) is never retried and never credited',
    userConfig: { destination: 'communityFund' },
    alsoInstalled: [{ module: FUND }],
    otherPlayers: [],
    setup: function () {
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerDeductCurrency?.callsFake(async () => {
        throw Object.assign(new Error('Request failed with status code 502'), { status: 502 });
      });
    },
    test: async function () {
      await tick(this);
      await tick(this);
      const deduct = this.client.stubs.playerOnGameserver.playerOnGameServerControllerDeductCurrency!;
      expect(deduct.callCount).to.equal(1);
      expect(rows(this, 'fund_total')).to.have.length(0);
      expect(rows(this, 'wt_fund_owed')).to.have.length(0);
      const last = JSON.parse(rows(this, 'wt_last_run')[0]!.value);
      expect(last).to.include({ total: 0, count: 0, unclear: 1 });
      expect(broadcasts(this)).to.deep.equal([]);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a player record that is gone (404) is skipped and the week still finishes',
    setup: function () {
      const t = this;
      const all = () => [t.pog, ...t.otherPlayers.map((p) => p.pog)];
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerGetOne?.callsFake(async (_gs: string, playerId: string) => {
        if (playerId === cid(t).pog.playerId) throw Object.assign(new Error('Request failed with status code 404'), { status: 404 });
        return { data: { data: all().find((p) => p.playerId === playerId) } } as any;
      });
    },
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
      expect(bal(this, cid(this))).to.equal(400000);
      expect(rowsLike(this, 'wt_done:')).to.have.length(1);
    },
  }),

  ...[
    { when: '2026-12-13T18:05:00.000Z', finished: false },
    { when: '2026-12-14T17:40:00.000Z', finished: true },
  ].map(({ when, finished }) =>
    createModuleTest({
      ...BASE,
      name: `a player that keeps failing ${finished ? 'no longer blocks the summary near the end of the window' : 'leaves the week open for a retry'}`,
      now: new Date(when),
      setup: function () {
        const t = this;
        const all = () => [t.pog, ...t.otherPlayers.map((p) => p.pog)];
        this.client.stubs.playerOnGameserver.playerOnGameServerControllerGetOne?.callsFake(async (_gs: string, playerId: string) => {
          if (playerId === cid(t).pog.playerId) throw Object.assign(new Error('Request failed with status code 500'), { status: 500 });
          return { data: { data: all().find((p) => p.playerId === playerId) } } as any;
        });
      },
      test: async function () {
        await tick(this);
        expect(bal(this, me(this))).to.equal(24700);
        expect(bal(this, cid(this))).to.equal(400000);
        expect(rowsLike(this, 'wt_done:')).to.have.length(finished ? 1 : 0);
        expect(rows(this, 'wt_last_run')).to.have.length(finished ? 1 : 0);
      },
    }),
  ),

  createModuleTest({
    ...BASE,
    name: 'when the player spends money mid-run, what went below the threshold is given back',
    currency: 15000,
    otherPlayers: [],
    setup: function () {
      const t = this;
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerDeductCurrency?.callsFake(async (_gs: string, playerId: string, input: any) => {
        t.currency.deduct(playerId, 4950); // a shop buy lands between the read and the deduction
        const next = t.currency.deduct(playerId, input.currency);
        (t.pog as any).currency = next;
        return { data: { data: { currency: next } } } as any;
      });
    },
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(10000);
      expect(this.pms()).to.deep.equal([
        'Wealth tax: 50 test coin taken (2% of your test coin above 10,000). It was removed from the economy. You now have 10,000.',
      ]);
      expect(JSON.parse(rows(this, 'wt_last_run')[0]!.value)).to.include({ total: 50, count: 1 });
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a disabled community-fund module is treated as not installed (burned)',
    userConfig: { destination: 'communityFund' },
    alsoInstalled: [{ module: FUND, systemConfig: { enabled: false } }],
    test: async function () {
      await tick(this);
      expect(bal(this, me(this))).to.equal(24700);
      expect(rows(this, 'fund_total')).to.have.length(0);
      expect(JSON.parse(rows(this, 'wt_last_run')[0]!.value)).to.include({ fellBack: true });
    },
  }),

  // ---------------- warnings ----------------
  createModuleTest({
    ...BASE,
    name: 'the day before, online players who will pay get one warning',
    now: new Date('2026-12-12T20:00:00.000Z'),
    test: async function () {
      await tick(this);
      await tick(this);
      expect(this.pms()).to.deep.equal([
        'Wealth tax in 22h 0m: about 300 test coin (2% of your test coin above 10,000). Type /wealthtax for details.',
      ]);
      expect(pmsOf(this, cid(this))).to.deep.equal([
        'Wealth tax in 22h 0m: about 5,000 test coin (2% of your test coin above 10,000). Type /wealthtax for details.',
      ]);
      expect(pmsOf(this, bob(this))).to.deep.equal([]);
      expect(pmsOf(this, dee(this))).to.deep.equal([]);
      expect(bal(this, me(this))).to.equal(25000);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'no warning outside the warning window',
    now: new Date('2026-12-12T17:00:00.000Z'),
    test: async function () {
      await tick(this);
      expect(this.messages).to.have.length(0);
    },
  }),

  // ---------------- commands ----------------
  createModuleTest({
    ...BASE,
    name: '/wealthtax shows the rule, the next run, the destination and the estimate',
    now: new Date('2026-12-10T12:00:00.000Z'),
    test: async function () {
      const r = await this.runCommand('wealthtax');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'Wealth tax: 2% of your test coin above 10,000, max 5,000 per week.',
        'Next run: Sun 2026-12-13 18:00 UTC (in 3d 6h). The money is removed from the economy.',
        'You have 25,000 test coin. At this balance your tax would be 300.',
      ]);
    },
  }),

  createModuleTest({
    ...BASE,
    name: '/wealthtax for an exempt or poor player, and with the community fund',
    permissions: EXEMPT,
    userConfig: { destination: 'communityFund', maxTaxPerPlayer: 0 },
    alsoInstalled: [{ module: FUND }],
    now: new Date('2026-12-10T12:00:00.000Z'),
    test: async function () {
      await this.runCommand('wealthtax');
      expect(this.pms()).to.deep.equal([
        'Wealth tax: 2% of your test coin above 10,000.',
        'Next run: Sun 2026-12-13 18:00 UTC (in 3d 6h). The money goes to the community fund.',
        'You have 25,000 test coin. You are exempt from the wealth tax.',
      ]);
    },
  }),

  createModuleTest({
    ...BASE,
    name: '/wealthtax says the run is going on while this week\'s run is still due',
    test: async function () {
      arm(this, '2026-12-13T18:00:00.000Z');
      await this.runCommand('wealthtax');
      expect(this.pms()[1]).to.equal('Next run: Sun 2026-12-13 18:00 UTC (running now). The money is removed from the economy.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: '/wealthtax below the threshold',
    currency: 9999,
    now: new Date('2026-12-10T12:00:00.000Z'),
    test: async function () {
      await this.runCommand('wealthtax');
      expect(this.pms()[2]).to.equal('You have 9,999 test coin. You pay no tax at this balance.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: '/wealthtax with the economy off',
    settings: {},
    test: async function () {
      const r = await this.runCommand('wealthtax');
      expect(r.success).to.be.false;
      expect(this.userError(r)).to.equal('The economy is turned off on this server, so there is no wealth tax.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: '/wealthtaxadmin needs WEALTH_TAX_MANAGE',
    test: async function () {
      const r = await this.runCommand('wealthtax-admin');
      expect(r.success).to.be.false;
      expect(this.userError(r)).to.equal('You do not have permission to manage the wealth tax.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: '/wealthtaxadmin shows the last run and a preview without changing money',
    permissions: MANAGE,
    test: async function () {
      let r = await this.runCommand('wealthtax-admin');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'No wealth tax run yet.',
        'Next run: Sun 2026-12-20 18:00 UTC.',
        'Preview if it ran now: 5,300 test coin from 2 players. Exempt and inactive players are left out.',
      ]);
      await tick(this);
      r = await this.runCommand('wealthtax-admin');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms().slice(4)).to.deep.equal([
        'Last run 2026-W50: 5,300 test coin from 2 players, burned.',
        'Next run: Sun 2026-12-20 18:00 UTC.',
        'Preview if it ran now: 5,294 test coin from 2 players. Exempt and inactive players are left out.',
      ]);
    },
  }),
];

describe('wealth-tax', () => {
  for (const t of tests) t.run();
});
