import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const JAIL = new URL('../../../jail/', import.meta.url);
const ECONOMY_ON = { economyEnabled: 'true' };
const NOW = new Date('2026-12-04T12:00:00.000Z');
const MIN = 60000;
const PLAY = [{ permission: 'HEIST_PLAY' }];
const iso = (offsetMin: number) => new Date(NOW.getTime() + offsetMin * MIN).toISOString();

// The harness runs commands as one acting player; switch it to act as the others.
function actAs(t: any, who: { player: any; pog: any }) {
  t.leader ??= { player: t.context.player, pog: t.context.pog };
  t.context.player = who.player;
  t.context.pog = who.pog;
}
const me = (t: any) => t.leader ?? { player: t.player, pog: t.pog };
const rows = (t: ModuleTest, key: string) => t.variables.all.filter((r) => r.key === key);
const rowsLike = (t: ModuleTest, prefix: string) => t.variables.all.filter((r) => r.key.startsWith(prefix));
const balance = (t: ModuleTest, who: { player: { id: string } }) => t.currency.balanceOf(who.player.id);
const broadcasts = (t: ModuleTest) => t.messages.filter((m: any) => m.recipientGameId === undefined).map((m) => m.message);

async function jailModuleId(t: ModuleTest) {
  const res = await t.client.stubs.module.moduleInstallationsControllerGetInstalledModules!({});
  const inst = res.data.data.find((i: { module: { name: string } }) => i.module.name === 'jail');
  if (!inst) throw new Error('jail not installed in test');
  return inst.moduleId;
}

async function run(t: any, who: any, name: string, args: Record<string, unknown> = {}) {
  actAs(t, who);
  return t.runCommand(name, args);
}

async function ok(t: any, who: any, name: string, args: Record<string, unknown> = {}) {
  const r = await run(t, who, name, args);
  expect(r.success, `${name}: ${t.userError(r) ?? JSON.stringify(r.logs)}`).to.be.true;
  return r;
}

async function fails(t: any, who: any, name: string, msg: string, args: Record<string, unknown> = {}) {
  const r = await run(t, who, name, args);
  expect(r.success, name).to.be.false;
  expect(t.userError(r), name).to.equal(msg);
}

/**
 * Seeds a heist whose join window ended, with `crew` members who already paid `stake`.
 * Mirrors what the heist and joinheist commands write.
 */
function seedHeist(t: ModuleTest, crew: Array<{ player: any; pog: any }>, stake = 100, extra: Record<string, unknown> = {}) {
  const id = 'h1';
  const leader = crew[0]!;
  t.variables.insert({
    key: 'heist_open',
    value: JSON.stringify({
      id,
      leaderId: leader.pog.playerId,
      leaderName: leader.player.name,
      stake,
      target: 'the city bank',
      openedAt: iso(-3),
      closesAt: iso(-1),
      gateExpiresAt: iso(14),
      ...extra,
    }),
    gameServerId: t.gameServerId,
    moduleId: t.moduleId,
    playerId: leader.pog.playerId,
  });
  t.variables.insert({ key: 'heist_start_gate', value: '1', expiresAt: iso(14), gameServerId: t.gameServerId, moduleId: t.moduleId });
  crew.forEach((m, i) => {
    t.variables.insert({
      key: `heist_crew:${id}`,
      value: JSON.stringify({ name: m.player.name, gameId: m.pog.gameId, stake, slot: i + 1, joinedAt: iso(-3 + i * 0.1) }),
      gameServerId: t.gameServerId,
      moduleId: t.moduleId,
      playerId: m.pog.playerId,
    });
    t.variables.insert({ key: 'heist_member', value: '1', expiresAt: iso(1440), gameServerId: t.gameServerId, moduleId: t.moduleId, playerId: m.pog.playerId });
  });
  return id;
}

const crewOf3 = (t: any) => [me(t), t.otherPlayers[0], t.otherPlayers[1]];
const THREE = {
  module: MODULE,
  settings: ECONOMY_ON,
  now: NOW,
  permissions: PLAY,
  player: { name: 'Ann' },
  currency: 1000,
  otherPlayers: [
    { name: 'Bob', currency: 1000, permissions: PLAY },
    { name: 'Cid', currency: 1000, permissions: PLAY },
  ],
};

const tests = [
  // ---------------- planning ----------------
  createModuleTest({
    ...THREE,
    name: 'heist takes the stake, opens the window and announces it',
    random: [0],
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 200 });
      expect(balance(this, me(this))).to.equal(800);
      expect(broadcasts(this)).to.deep.equal([
        'Ann is planning a heist on the city bank! Stake: 200 test coin.',
        'Type /joinheist within 2m to join. Need 2 crew, success chance starts at 30% and grows with every extra member.',
      ]);
      expect(this.pms()).to.deep.equal(['You paid 200 test coin. The heist starts in 2m.']);
      const heist = JSON.parse(rows(this, 'heist_open')[0]!.value);
      expect(heist.stake).to.equal(200);
      expect(heist.closesAt).to.equal(iso(2));
      expect(rowsLike(this, 'heist_crew:')).to.have.length(1);
      expect(rows(this, 'heist_member')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'heist with no amount uses the minimum stake',
    test: async function () {
      await ok(this, me(this), 'heist');
      expect(balance(this, me(this))).to.equal(900);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'heist refuses a stake out of range, a fraction and a negative stake, and takes nothing',
    test: async function () {
      const msg = 'The stake must be a whole number from 100 test coin to 2,000 test coin.';
      await fails(this, me(this), 'heist', msg, { stake: 50 });
      await fails(this, me(this), 'heist', msg, { stake: 2001 });
      await fails(this, me(this), 'heist', msg, { stake: 150.5 });
      await fails(this, me(this), 'heist', msg, { stake: -500 });
      expect(balance(this, me(this))).to.equal(1000);
      expect(this.variables.all).to.have.length(0);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'heist needs HEIST_PLAY',
    permissions: [],
    test: async function () {
      await fails(this, me(this), 'heist', 'You do not have permission to take part in heists.');
      expect(balance(this, me(this))).to.equal(1000);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'heist is refused when the economy is off',
    settings: { economyEnabled: 'false' },
    test: async function () {
      await fails(this, me(this), 'heist', 'The economy is turned off on this server, so there are no heists here.');
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'heist needs the stake in the wallet and leaves no gates behind',
    currency: 150,
    test: async function () {
      await fails(this, me(this), 'heist', 'You need 200 test coin in your wallet for this stake. You have 150 test coin.', { stake: 200 });
      expect(balance(this, me(this))).to.equal(150);
      expect(this.variables.all).to.have.length(0);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'a second heist while one forms shows the forming heist and charges nothing',
    random: [0],
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 200 });
      await fails(
        this,
        this.otherPlayers[0],
        'heist',
        'A heist on the city bank is forming (1 crew: Ann). Stake 200 test coin. Join with /joinheist within 2m.',
        { stake: 500 },
      );
      expect(balance(this, this.otherPlayers[0])).to.equal(1000);
      expect(rows(this, 'heist_open')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'during the global cooldown no new heist can start',
    setup: function () {
      this.variables.insert({ key: 'heist_start_gate', value: '1', expiresAt: iso(10), gameServerId: this.gameServerId, moduleId: this.moduleId });
    },
    test: async function () {
      await fails(this, me(this), 'heist', 'The police are still on alert. The next heist can start in 10m.');
      expect(balance(this, me(this))).to.equal(1000);
      expect(rows(this, 'heist_member')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'a player on cooldown cannot plan or join',
    setup: function () {
      this.variables.insert({
        key: 'heist_cooldown',
        value: String(NOW.getTime() + 20 * MIN),
        expiresAt: iso(20),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
        playerId: this.pog.playerId,
      });
    },
    test: async function () {
      await fails(this, me(this), 'heist', 'Lie low for a while. You can do another heist in 20m.');
      await ok(this, this.otherPlayers[0], 'heist');
      await fails(this, me(this), 'joinheist', 'Lie low for a while. You can do another heist in 20m.');
      expect(balance(this, me(this))).to.equal(1000);
    },
  }),

  // ---------------- joining ----------------
  createModuleTest({
    ...THREE,
    name: 'joinheist takes the same stake and announces the crew and chance',
    random: [0],
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 300 });
      await ok(this, this.otherPlayers[0], 'joinheist');
      await ok(this, this.otherPlayers[1], 'joinheist');
      expect(balance(this, this.otherPlayers[0])).to.equal(700);
      expect(balance(this, this.otherPlayers[1])).to.equal(700);
      expect(broadcasts(this).slice(2)).to.deep.equal([
        'Bob joins the heist on the city bank. Crew (2): Ann, Bob. Success chance: 30%.',
        'Cid joins the heist on the city bank. Crew (3): Ann, Bob, Cid. Success chance: 38%.',
      ]);
      expect(this.client.pmsTo(this.otherPlayers[0].pog.gameId)).to.deep.equal(['You joined the heist on the city bank and paid 300 test coin.']);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'nobody can join twice or join their own heist, and is charged once',
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 100 });
      await fails(this, me(this), 'joinheist', 'You are already in a heist crew.');
      await ok(this, this.otherPlayers[0], 'joinheist');
      await fails(this, this.otherPlayers[0], 'joinheist', 'You are already in a heist crew.');
      expect(balance(this, me(this))).to.equal(900);
      expect(balance(this, this.otherPlayers[0])).to.equal(900);
      expect(rowsLike(this, 'heist_crew:')).to.have.length(2);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'two joins sent at once by one player charge once',
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 100 });
      actAs(this, this.otherPlayers[0]);
      const [a, b] = await Promise.all([this.runCommand('joinheist'), this.runCommand('joinheist')]);
      expect([a.success, b.success].filter(Boolean)).to.have.length(1);
      expect(balance(this, this.otherPlayers[0])).to.equal(900);
      expect(rowsLike(this, 'heist_crew:')).to.have.length(2);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'joinheist without a forming heist explains how to start one',
    test: async function () {
      await fails(this, me(this), 'joinheist', 'No heist is forming right now. Plan one with /heist [stake].');
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'joinheist needs the stake and leaves no member gate',
    otherPlayers: [{ name: 'Bob', currency: 50, permissions: PLAY }],
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 100 });
      await fails(this, this.otherPlayers[0], 'joinheist', 'This heist needs a stake of 100 test coin. You have 50 test coin.');
      expect(balance(this, this.otherPlayers[0])).to.equal(50);
      expect(rows(this, 'heist_member')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'the crew cannot grow beyond maxCrew',
    userConfig: { maxCrew: 2 },
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 100 });
      await ok(this, this.otherPlayers[0], 'joinheist');
      await fails(this, this.otherPlayers[1], 'joinheist', 'The crew is full (2 members).');
      expect(balance(this, this.otherPlayers[1])).to.equal(1000);
      expect(rows(this, 'heist_member')).to.have.length(2);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'a join that lands after the heist closed is refunded exactly once',
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 100 });
      const id = JSON.parse(rows(this, 'heist_open')[0]!.value).id;
      this.variables.insert({ key: `heist_closed:${id}`, value: '1', expiresAt: iso(1440), gameServerId: this.gameServerId, moduleId: this.moduleId });
      await fails(this, this.otherPlayers[0], 'joinheist', 'Too late: the heist just started without you. Your stake is refunded.');
      expect(balance(this, this.otherPlayers[0])).to.equal(1000);
      expect(rowsLike(this, 'heist_crew:').map((r) => r.playerId)).to.deep.equal([me(this).pog.playerId]);
      expect(rows(this, 'heist_member')).to.have.length(1);
    },
  }),

  // ---------------- resolving ----------------
  createModuleTest({
    ...THREE,
    name: 'cron does nothing while the join window is open',
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 100 });
      const r = await this.runCronJob('heist-tick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(rows(this, 'heist_open')).to.have.length(1);
      expect(balance(this, me(this))).to.equal(900);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'too few crew: full refund, no cooldowns, the next heist can start right away',
    test: async function () {
      seedHeist(this, [me(this)], 100);
      const r = await this.runCronJob('heist-tick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(balance(this, me(this))).to.equal(1100);
      expect(broadcasts(this)).to.deep.equal(['The heist on the city bank is off: only 1 of 2 crew showed up. Every stake is refunded.']);
      expect(this.pms()).to.deep.equal(['Heist: your stake of 100 test coin is refunded.']);
      expect(rows(this, 'heist_open')).to.have.length(0);
      expect(rows(this, 'heist_member')).to.have.length(0);
      expect(rows(this, 'heist_cooldown')).to.have.length(0);
      expect(rows(this, 'heist_start_gate')).to.have.length(0);
      await ok(this, me(this), 'heist');
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'success pays stake x multiplier to every member and starts cooldowns',
    random: [0.1, 0],
    test: async function () {
      seedHeist(this, crewOf3(this), 100);
      const r = await this.runCronJob('heist-tick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      for (const m of crewOf3(this)) expect(balance(this, m)).to.equal(1180);
      expect(broadcasts(this)).to.deep.equal([
        'The crew (Ann, Bob, Cid) cracked the vault at the city bank and got away clean!',
        'Every member gets 180 test coin for a 100 stake. Profit is capped at 5,000 test coin per player per day.',
      ]);
      expect(this.pms()).to.deep.equal(['Heist: your share is 180 test coin (stake 100 test coin back plus 80 test coin).']);
      expect(rows(this, 'heist_cooldown')).to.have.length(3);
      expect(rows(this, 'heist_member')).to.have.length(0);
      expect(rowsLike(this, 'heist_crew:')).to.have.length(0);
      expect(rows(this, 'heist_open')).to.have.length(0);
      // the global cooldown stays
      expect(rows(this, 'heist_start_gate')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'failure keeps the stakes',
    random: [0.99, 0],
    test: async function () {
      seedHeist(this, crewOf3(this), 100);
      const r = await this.runCronJob('heist-tick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      for (const m of crewOf3(this)) expect(balance(this, m)).to.equal(1000);
      expect(broadcasts(this)).to.deep.equal(['The alarm at the city bank went off. Ann, Bob, Cid ran, and the stakes are gone.']);
      expect(this.pms()).to.deep.equal(['Heist: you lost your stake of 100 test coin.']);
      expect(rows(this, 'heist_cooldown')).to.have.length(3);
      expect(rows(this, 'heist_member')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'the success chance is capped',
    userConfig: { baseSuccessPercent: 50, perMemberBonusPercent: 50, maxSuccessPercent: 55 },
    random: [0.56, 0],
    test: async function () {
      seedHeist(this, crewOf3(this), 100);
      await this.runCronJob('heist-tick');
      for (const m of crewOf3(this)) expect(balance(this, m)).to.equal(1000);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'the daily profit cap limits the profit, the stake always comes back',
    userConfig: { dailyProfitCap: 100, payoutMultiplier: 2 },
    random: [0, 0],
    setup: function () {
      this.variables.insert({
        key: 'heist_profit:2026-12-04',
        value: '60',
        expiresAt: iso(2880),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
        playerId: this.pog.playerId,
      });
    },
    test: async function () {
      seedHeist(this, crewOf3(this), 100);
      await this.runCronJob('heist-tick');
      expect(balance(this, me(this))).to.equal(1140);
      expect(balance(this, this.otherPlayers[0])).to.equal(1200);
      expect(this.pms()).to.deep.equal(['Heist: your share is 140 test coin. You hit the daily heist profit cap of 100 test coin.']);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'two overlapping cron runs resolve the heist once',
    random: [0.1, 0],
    test: async function () {
      seedHeist(this, crewOf3(this), 100);
      const [a, b] = await Promise.all([this.runCronJob('heist-tick'), this.runCronJob('heist-tick')]);
      expect(a.success && b.success, JSON.stringify([a.logs, b.logs])).to.be.true;
      await this.runCronJob('heist-tick');
      for (const m of crewOf3(this)) expect(balance(this, m)).to.equal(1180);
      expect(broadcasts(this)).to.have.length(2);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'a run that finds another runner holding the lock does nothing',
    test: async function () {
      const id = seedHeist(this, crewOf3(this), 100);
      this.variables.insert({ key: `heist_run:${id}`, value: '1', expiresAt: iso(2), gameServerId: this.gameServerId, moduleId: this.moduleId });
      await this.runCronJob('heist-tick');
      for (const m of crewOf3(this)) expect(balance(this, m)).to.equal(1000);
      expect(rows(this, 'heist_open')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'a rerun after a crash keeps the stored outcome and never pays a settled member again',
    random: [0.99, 0],
    test: async function () {
      const id = seedHeist(this, crewOf3(this), 100, { outcome: 'success', crewSize: 3, crewIds: crewOf3(this).map((m: any) => m.pog.playerId) });
      // Ann was already paid by the crashed run.
      this.variables.insert({ key: `heist_settle:${id}`, value: '1', expiresAt: iso(1440), gameServerId: this.gameServerId, moduleId: this.moduleId, playerId: this.pog.playerId });
      await this.runCronJob('heist-tick');
      expect(balance(this, me(this))).to.equal(1000);
      expect(balance(this, this.otherPlayers[0])).to.equal(1180);
      expect(balance(this, this.otherPlayers[1])).to.equal(1180);
      expect(broadcasts(this)).to.have.length(0);
      expect(rows(this, 'heist_open')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'full flow: plan, join, run, then everybody is on cooldown',
    random: [0, 0.2, 0],
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 100 });
      await ok(this, this.otherPlayers[0], 'joinheist');
      // close the window
      const row = rows(this, 'heist_open')[0]!;
      row.value = JSON.stringify({ ...JSON.parse(row.value), closesAt: iso(-1) });
      await this.runCronJob('heist-tick');
      expect(balance(this, me(this))).to.equal(1080);
      expect(balance(this, this.otherPlayers[0])).to.equal(1080);
      await fails(this, this.otherPlayers[0], 'heist', 'Lie low for a while. You can do another heist in 30m.');
      await fails(this, this.otherPlayers[1], 'heist', 'The police are still on alert. The next heist can start in 17m.');
    },
  }),

  // ---------------- review fixes: money safety ----------------
  createModuleTest({
    ...THREE,
    name: 'a failed payout is not retried blindly (a lost reply must not pay twice) and its profit is not counted',
    random: [0.1, 0],
    test: async function () {
      seedHeist(this, crewOf3(this), 100);
      const add = this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!;
      add.withArgs(this.gameServerId, this.otherPlayers[0].pog.playerId).rejects(new Error('timeout of 10000ms exceeded'));
      const r = await this.runCronJob('heist-tick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(add.withArgs(this.gameServerId, this.otherPlayers[0].pog.playerId).callCount).to.equal(1);
      expect(balance(this, me(this))).to.equal(1180);
      expect(balance(this, this.otherPlayers[1])).to.equal(1180);
      const profit = this.variables.all.find((v) => v.key === 'heist_profit:2026-12-04' && v.playerId === this.otherPlayers[0].pog.playerId);
      expect(Number(profit?.value ?? 0)).to.equal(0);
      // a rerun never pays the failed member again (an admin fixes it by hand)
      await this.runCronJob('heist-tick');
      expect(add.callCount).to.equal(3);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'an error before paying a member keeps them for the next run, which pays everybody exactly once',
    random: [0.1, 0],
    test: async function () {
      seedHeist(this, crewOf3(this), 100);
      const inc = this.client.stubs.variable.variableControllerIncrement!;
      // calls: run lock, closed, Ann settle, Ann profit, Bob settle, Bob profit <- fails
      inc.onCall(5).rejects(new Error('Request failed with status code 500'));
      const first = await this.runCronJob('heist-tick');
      expect(inc.getCall(5).args[0]).to.include({ key: 'heist_profit:2026-12-04', playerId: this.otherPlayers[0].pog.playerId });
      expect(first.success, JSON.stringify(first.logs)).to.be.true;
      expect(balance(this, me(this))).to.equal(1180);
      expect(balance(this, this.otherPlayers[0])).to.equal(1000);
      expect(rows(this, 'heist_open')).to.have.length(1);
      expect(rowsLike(this, 'heist_crew:').map((r) => r.playerId)).to.deep.equal([this.otherPlayers[0].pog.playerId]);
      await this.runCronJob('heist-tick');
      await this.runCronJob('heist-tick');
      for (const m of crewOf3(this)) expect(balance(this, m)).to.equal(1180);
      expect(rows(this, 'heist_open')).to.have.length(0);
      expect(broadcasts(this)).to.have.length(2);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'a late joiner that refunds itself does not count toward the crew size',
    random: [0, 0],
    test: async function () {
      const id = seedHeist(this, [me(this), this.otherPlayers[0]], 100);
      // Bob's row slipped in after the close, and his joinheist already took ownership to refund himself.
      this.variables.insert({ key: `heist_owner:${id}`, value: 'joiner', expiresAt: iso(1440), gameServerId: this.gameServerId, moduleId: this.moduleId, playerId: this.otherPlayers[0].pog.playerId });
      const r = await this.runCronJob('heist-tick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(broadcasts(this)).to.deep.equal(['The heist on the city bank is off: only 1 of 2 crew showed up. Every stake is refunded.']);
      expect(balance(this, me(this))).to.equal(1100);
      // the resolver leaves Bob to his own refund
      expect(balance(this, this.otherPlayers[0])).to.equal(1000);
      expect(rows(this, 'heist_open')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'a crew row that shows up after the crew was fixed is refunded once, never paid as crew',
    random: [0.1, 0],
    test: async function () {
      const two = [me(this), this.otherPlayers[0]];
      seedHeist(this, crewOf3(this), 100, { outcome: 'success', crewSize: 2, crewIds: two.map((m: any) => m.pog.playerId) });
      await this.runCronJob('heist-tick');
      await this.runCronJob('heist-tick');
      for (const m of two) expect(balance(this, m)).to.equal(1180);
      expect(balance(this, this.otherPlayers[1])).to.equal(1100);
      expect(rowsLike(this, 'heist_crew:')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'joining right as the cron resolves: a member the resolver already owns is paid once, not refunded',
    random: [0, 0.1, 0],
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 100 });
      const row = rows(this, 'heist_open')[0]!;
      const id = JSON.parse(row.value).id;
      // The resolver closed the heist and already counted Bob while his join was still running.
      this.variables.insert({ key: `heist_closed:${id}`, value: '1', expiresAt: iso(1440), gameServerId: this.gameServerId, moduleId: this.moduleId });
      this.variables.insert({ key: `heist_owner:${id}`, value: 'resolver', expiresAt: iso(1440), gameServerId: this.gameServerId, moduleId: this.moduleId, playerId: this.otherPlayers[0].pog.playerId });
      await ok(this, this.otherPlayers[0], 'joinheist');
      expect(balance(this, this.otherPlayers[0])).to.equal(900);
      row.value = JSON.stringify({ ...JSON.parse(row.value), closesAt: iso(-1) });
      await this.runCronJob('heist-tick');
      await this.runCronJob('heist-tick');
      expect(balance(this, me(this))).to.equal(1080);
      expect(balance(this, this.otherPlayers[0])).to.equal(1080);
      expect(rowsLike(this, 'heist_crew:')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'minCrew above maxCrew is clamped, so a full crew is not called off',
    userConfig: { minCrew: 5, maxCrew: 3 },
    random: [0.1, 0],
    test: async function () {
      seedHeist(this, crewOf3(this), 100);
      await this.runCronJob('heist-tick');
      for (const m of crewOf3(this)) expect(balance(this, m)).to.equal(1180);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'a target with a line break goes to chat as one line',
    userConfig: { targets: ['the bank\nvault'] },
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 100 });
      expect(broadcasts(this)[0]).to.equal('Ann is planning a heist on the bank vault! Stake: 100 test coin.');
    },
  }),

  // ---------------- admin ----------------
  createModuleTest({
    ...THREE,
    name: 'heistcancel refunds every stake and frees the server',
    random: [0],
    permissions: [...PLAY, { permission: 'HEIST_MANAGE' }],
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 100 });
      await ok(this, this.otherPlayers[0], 'joinheist');
      await ok(this, me(this), 'heistcancel');
      expect(balance(this, me(this))).to.equal(1000);
      expect(balance(this, this.otherPlayers[0])).to.equal(1000);
      expect(broadcasts(this)).to.include('Staff called off the heist on the city bank. Every stake is refunded.');
      expect(this.pms()).to.include('Called off 1 heist. Every stake is refunded.');
      expect(rows(this, 'heist_start_gate')).to.have.length(0);
      expect(rows(this, 'heist_member')).to.have.length(0);
      // the cron finds nothing left to pay
      await this.runCronJob('heist-tick');
      expect(balance(this, me(this))).to.equal(1000);
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'heistcancel needs HEIST_MANAGE',
    test: async function () {
      await ok(this, me(this), 'heist', { stake: 100 });
      await fails(this, me(this), 'heistcancel', 'You do not have permission to call off heists.');
      expect(balance(this, me(this))).to.equal(900);
    },
  }),

  // ---------------- jail integration ----------------
  createModuleTest({
    ...THREE,
    name: 'a failed heist jails the crew when failJailMinutes is set and the jail module is installed',
    random: [0.99, 0],
    userConfig: { failJailMinutes: 5 },
    alsoInstalled: [{ module: JAIL }],
    setup: async function () {
      this.variables.insert({
        key: 'jail_location',
        value: JSON.stringify({ x: 100, y: 50, z: -100, dimension: null }),
        gameServerId: this.gameServerId,
        moduleId: await jailModuleId(this),
      });
    },
    test: async function () {
      seedHeist(this, crewOf3(this), 100);
      const r = await this.runCronJob('heist-tick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      const records = rows(this, 'jail_record').map((row) => JSON.parse(row.value));
      expect(records).to.have.length(3);
      expect(records.every((rec) => rec.status === 'jailed' && rec.by === 'heist' && rec.until === iso(5))).to.be.true;
      expect(this.pms()).to.include('The police take you to jail for 5m.');
    },
  }),

  createModuleTest({
    ...THREE,
    name: 'a failed heist jails nobody by default',
    random: [0.99, 0],
    alsoInstalled: [{ module: JAIL }],
    test: async function () {
      seedHeist(this, crewOf3(this), 100);
      await this.runCronJob('heist-tick');
      expect(rows(this, 'jail_record')).to.have.length(0);
    },
  }),
];

describe('heist', () => {
  for (const t of tests) t.run();
});
