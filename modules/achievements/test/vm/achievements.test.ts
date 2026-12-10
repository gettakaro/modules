import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const ECONOMY_ON = { economyEnabled: 'true', commandPrefix: '/', currencyName: 'coins' };
const ECONOMY_OFF = { economyEnabled: 'false', commandPrefix: '/', currencyName: 'coins' };
const NOW = new Date('2026-12-10T12:02:00.000Z');

const ACH = (over: Record<string, unknown>) => ({ points: 10, rewardCurrency: 0, title: '', ...over });
const SMALL = {
  broadcastUnlocks: false,
  achievements: [
    ACH({ id: 'k1', name: 'Hunter (Bronze)', stat: 'kills', threshold: 3, rewardCurrency: 100 }),
    ACH({ id: 'k2', name: 'Hunter (Silver)', stat: 'kills', threshold: 5, rewardCurrency: 500, points: 25, title: 'Hunter' }),
    ACH({ id: 'p1', name: 'Duelist (Bronze)', stat: 'pvpKills', threshold: 1, rewardCurrency: 50 }),
    ACH({ id: 'd1', name: 'Survivor (Bronze)', stat: 'deaths', threshold: 1, rewardCurrency: 0 }),
    ACH({ id: 't1', name: 'Regular (Bronze)', stat: 'playtimeMinutes', threshold: 5, rewardCurrency: 70 }),
    ACH({ id: 'day1', name: 'Loyal (Bronze)', stat: 'daysPlayed', threshold: 1, rewardCurrency: 10 }),
    ACH({ id: 'v1', name: 'Supporter (Bronze)', stat: 'votes', threshold: 2, rewardCurrency: 30 }),
    ACH({ id: 'e1', name: 'Earner (Bronze)', stat: 'currencyEarned', threshold: 1000, rewardCurrency: 200, title: 'Trader', points: 50 }),
  ],
};

const rows = (t: ModuleTest, key: string) => t.variables.all.filter((r) => r.key === key);
const rowsLike = (t: ModuleTest, prefix: string) => t.variables.all.filter((r) => r.key.startsWith(prefix));
const points = (t: ModuleTest, playerId: string) => {
  const r = t.variables.all.find((v) => v.key === 'ach_points' && v.playerId === playerId);
  return r ? Number(r.value) : 0;
};
const stat = (t: ModuleTest, playerId: string, s: string) => {
  const r = t.variables.all.find((v) => v.key === `ach_stat:${s}` && v.playerId === playerId);
  return r ? Number(r.value) : 0;
};
const unlocked = (t: ModuleTest, playerId: string) =>
  t.variables.all
    .filter((v) => v.key.startsWith('ach_unlock:') && v.playerId === playerId)
    .map((v) => v.key.slice('ach_unlock:'.length))
    .sort();
const owed = (t: ModuleTest, playerId: string) => {
  const r = t.variables.all.find((v) => v.key === 'ach_owed' && v.playerId === playerId);
  return r ? Number(r.value) : 0;
};
const seedStat = (t: ModuleTest, playerId: string, s: string, value: number) =>
  t.variables.insert({ key: `ach_stat:${s}`, value: String(value), gameServerId: t.gameServerId, moduleId: t.moduleId, playerId });
const seedUnlock = (t: ModuleTest, playerId: string, id: string) =>
  t.variables.insert({ key: `ach_unlock:${id}`, value: '1', gameServerId: t.gameServerId, moduleId: t.moduleId, playerId });
const seedPoints = (t: ModuleTest, playerId: string, value: number) =>
  t.variables.insert({ key: 'ach_points', value: String(value), gameServerId: t.gameServerId, moduleId: t.moduleId, playerId });
const broadcasts = (t: ModuleTest) => t.messages.filter((m: any) => m.recipientGameId === undefined).map((m) => m.message);

function actAs(t: any, who: { player: any; pog: any }) {
  t.context.player = who.player;
  t.context.pog = who.pog;
}

function refused(message = 'Request failed with status code 400') {
  return Object.assign(new Error(message), { response: { status: 400 } });
}
function timeout() {
  return new Error('timeout of 10000ms exceeded');
}

const kill = (t: ModuleTest, entity = 'zombieArlene') => t.runHook('on-entity-killed', { eventData: { entity } });
const ok = (r: { success: boolean; logs: unknown }) => expect(r.success, JSON.stringify(r.logs)).to.be.true;

const tests = [
  // ---------------- kills + exactly-once ----------------
  createModuleTest({
    name: 'kills count from the kill event and pay each tier once, on the crossing kill',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: { ...SMALL, broadcastUnlocks: true },
    now: NOW,
    test: async function () {
      for (let i = 0; i < 2; i++) ok(await kill(this));
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
      ok(await kill(this));
      expect(this.currency.balanceOf(this.player.id)).to.equal(100);
      expect(this.pms()).to.deep.equal(['Achievement unlocked: Hunter (Bronze)! Reward: 100 coins.']);
      expect(broadcasts(this)).to.have.length(1);
      expect(broadcasts(this)[0]).to.match(/ unlocked the achievement Hunter \(Bronze\)!$/);
      ok(await kill(this));
      ok(await kill(this));
      expect(this.currency.balanceOf(this.player.id)).to.equal(600);
      expect(this.pms()[1]).to.equal('Achievement unlocked: Hunter (Silver)! Reward: 500 coins. Title unlocked: Hunter.');
      for (let i = 0; i < 5; i++) ok(await kill(this));
      expect(stat(this, this.player.id, 'kills')).to.equal(10);
      expect(this.currency.balanceOf(this.player.id)).to.equal(600);
      expect(unlocked(this, this.player.id)).to.deep.equal(['k1', 'k2']);
      expect(points(this, this.player.id)).to.equal(35);
    },
  }),

  createModuleTest({
    name: 'ten kills at the same moment pay every tier exactly once',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      const results = await Promise.all(Array.from({ length: 10 }, () => kill(this)));
      for (const r of results) ok(r);
      expect(stat(this, this.player.id, 'kills')).to.equal(10);
      expect(this.currency.balanceOf(this.player.id)).to.equal(600);
      expect(rows(this, 'ach_unlock:k1')).to.have.length(1);
      expect(rows(this, 'ach_unlock:k2')).to.have.length(1);
    },
  }),

  createModuleTest({
    name: 'a lost unlock gate race pays nothing (gate already taken by another event)',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    setup: function () {
      seedStat(this, this.player.id, 'kills', 2);
      seedUnlock(this, this.player.id, 'k1');
    },
    test: async function () {
      ok(await kill(this));
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
      expect(this.pms()).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'an unclear unlock gate pays nothing',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    setup: function () {
      seedStat(this, this.player.id, 'kills', 2);
      const inc = this.client.stubs.variable.variableControllerIncrement!;
      // First increment (the stat) works, the gate call times out.
      inc.onSecondCall().rejects(timeout());
    },
    test: async function () {
      ok(await kill(this));
      expect(stat(this, this.player.id, 'kills')).to.equal(3);
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'kill filter only counts matching entities',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: { ...SMALL, killEntityFilter: 'zombie, wolf' },
    now: NOW,
    test: async function () {
      ok(await kill(this, 'animalChicken'));
      ok(await kill(this, 'ZombieBoe'));
      ok(await kill(this, 'animalWolf'));
      expect(stat(this, this.player.id, 'kills')).to.equal(2);
    },
  }),

  createModuleTest({
    name: 'reward 0 and points 0 work: unlocks without paying',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      ok(await this.runHook('on-player-death', { eventData: {} }));
      expect(unlocked(this, this.player.id)).to.deep.equal(['d1']);
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
      expect(this.pms()).to.deep.equal(['Achievement unlocked: Survivor (Bronze)!']);
    },
  }),

  // ---------------- PvP ----------------
  createModuleTest({
    name: 'PvP kill counts for the attacker from the death event, once per victim per cooldown',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      const event = { player: { gameId: this.pog.gameId }, attacker: { gameId: killer.pog.gameId, name: 'Killer' } };
      ok(await this.runHook('on-player-death', { eventData: event }));
      ok(await this.runHook('on-player-death', { eventData: event }));
      expect(stat(this, killer.player.id, 'pvpKills')).to.equal(1);
      expect(stat(this, this.player.id, 'deaths')).to.equal(2);
      expect(this.currency.balanceOf(killer.player.id)).to.equal(50);
      expect(this.client.pmsTo(killer.pog.gameId)).to.deep.equal(['Achievement unlocked: Duelist (Bronze)! Reward: 50 coins.']);
    },
  }),

  createModuleTest({
    name: 'PvP cooldown 0 counts every kill; self-kill and unknown attacker never count',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: { ...SMALL, pvpRepeatCooldownMinutes: 0 },
    now: NOW,
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      const event = { player: { gameId: this.pog.gameId }, attacker: { gameId: killer.pog.gameId } };
      ok(await this.runHook('on-player-death', { eventData: event }));
      ok(await this.runHook('on-player-death', { eventData: event }));
      ok(await this.runHook('on-player-death', { eventData: { player: { gameId: this.pog.gameId }, attacker: { gameId: this.pog.gameId } } }));
      ok(await this.runHook('on-player-death', { eventData: { player: { gameId: this.pog.gameId }, attacker: { gameId: 'nobody' } } }));
      expect(stat(this, killer.player.id, 'pvpKills')).to.equal(2);
      expect(stat(this, this.player.id, 'pvpKills')).to.equal(0);
    },
  }),

  // ---------------- currency earned ----------------
  createModuleTest({
    name: 'currency earned counts module/reward sources, never transfers, admin grants or our own rewards',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      const add = (eventData: Record<string, unknown>) => this.runHook('on-currency-added', { eventData });
      ok(await add({ amount: 400, source: 'module', reason: 'Zombie kill reward' }));
      ok(await add({ amount: 500, source: 'transfer' }));
      ok(await add({ amount: 500, source: 'admin' }));
      ok(await add({ amount: 500, source: 'reward', reason: 'Achievement reward: k1' }));
      expect(stat(this, this.player.id, 'currencyEarned')).to.equal(400);
      ok(await add({ amount: 600 })); // no source = module
      expect(stat(this, this.player.id, 'currencyEarned')).to.equal(1000);
      expect(this.currency.balanceOf(this.player.id)).to.equal(200);
      expect(this.pms()).to.deep.equal(['Achievement unlocked: Earner (Bronze)! Reward: 200 coins. Title unlocked: Trader.']);
    },
  }),

  createModuleTest({
    name: 'our own payout does not count as earned (real reward call goes through the hook)',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      seedStat(this, this.player.id, 'kills', 2);
      ok(await kill(this));
      const call = this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.firstCall;
      const body = call.args[2] as { currency: number; reason: string; source: string };
      expect(body).to.deep.equal({ currency: 100, source: 'reward', reason: 'Achievement reward: k1' });
      ok(await this.runHook('on-currency-added', { eventData: { amount: 100, source: 'reward', reason: body.reason } }));
      expect(stat(this, this.player.id, 'currencyEarned')).to.equal(0);
    },
  }),

  // ---------------- votes ----------------
  createModuleTest({
    name: 'votes: only verified, each vote id once',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      const vote = (voteId: string, verified = true) => this.runHook('on-vote-cast', { eventData: { voteId, verified } });
      ok(await vote('a', false));
      ok(await vote('a'));
      ok(await vote('a'));
      expect(stat(this, this.player.id, 'votes')).to.equal(1);
      const both = await Promise.all([vote('b'), vote('b')]);
      for (const r of both) ok(r);
      expect(stat(this, this.player.id, 'votes')).to.equal(2);
      expect(this.currency.balanceOf(this.player.id)).to.equal(30);
    },
  }),

  // ---------------- economy off / refused pay ----------------
  createModuleTest({
    name: 'economy off: reward is saved as owed, then paid once by the cron when the economy is on',
    module: MODULE,
    settings: ECONOMY_OFF,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      seedStat(this, this.player.id, 'kills', 2);
      ok(await kill(this));
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
      expect(owed(this, this.player.id)).to.equal(100);
      expect(this.pms()[0]).to.equal('Achievement unlocked: Hunter (Bronze)! 100 coins is saved for you and paid as soon as possible.');
      // economy turned on
      this.client.stubs.settings.settingsControllerGetOne!.callsFake(async (key: string) => ({
        data: { data: { key, value: (ECONOMY_ON as Record<string, string>)[key] } },
      }) as any);
      ok(await this.runCronJob('tick'));
      ok(await this.runCronJob('tick')); // same slot: does nothing
      // t1 (5 min playtime, 70) and day1 (10) unlock on this tick, the owed 100 is paid too
      expect(this.currency.balanceOf(this.player.id)).to.equal(180);
      expect(owed(this, this.player.id)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'a refused payout is saved as owed; an unclear one is never retried',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    setup: function () {
      seedStat(this, this.player.id, 'kills', 2);
      const add = this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!;
      add.onFirstCall().rejects(refused());
      add.onSecondCall().rejects(timeout());
    },
    test: async function () {
      ok(await kill(this));
      expect(owed(this, this.player.id)).to.equal(100);
      ok(await kill(this));
      ok(await kill(this));
      expect(owed(this, this.player.id)).to.equal(100);
      expect(this.pms()[1]).to.equal(
        'Achievement unlocked: Hunter (Silver)! Title unlocked: Hunter. The 500 coins reward may not have arrived. Ask an admin.',
      );
    },
  }),

  // ---------------- cron ----------------
  createModuleTest({
    name: 'cron: two runs at once credit playtime and the day once',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      const both = await Promise.all([this.runCronJob('tick'), this.runCronJob('tick')]);
      for (const r of both) ok(r);
      expect(stat(this, this.player.id, 'playtimeMinutes')).to.equal(5);
      expect(stat(this, this.player.id, 'daysPlayed')).to.equal(1);
      expect(this.currency.balanceOf(this.player.id)).to.equal(80);
      expect(unlocked(this, this.player.id)).to.deep.equal(['day1', 't1']);
    },
  }),

  createModuleTest({
    name: 'cron: elapsed time since the last run is credited, capped at 15 minutes',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    setup: function () {
      this.variables.insert({ key: 'ach_lasttick', value: String(NOW.getTime() - 60 * 60000), gameServerId: this.gameServerId, moduleId: this.moduleId });
    },
    test: async function () {
      ok(await this.runCronJob('tick'));
      expect(stat(this, this.player.id, 'playtimeMinutes')).to.equal(15);
    },
  }),

  createModuleTest({
    name: 'cron sweep unlocks what a lowered threshold already reached, once',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    setup: function () {
      seedStat(this, this.player.id, 'kills', 7);
      seedUnlock(this, this.player.id, 'k1');
      seedStat(this, this.player.id, 'daysPlayed', 5);
      seedUnlock(this, this.player.id, 'day1');
      this.variables.insert({ key: 'ach_lastday', value: '2026-12-10', gameServerId: this.gameServerId, moduleId: this.moduleId, playerId: this.player.id });
    },
    test: async function () {
      ok(await this.runCronJob('tick'));
      // k2 (5 kills) was missed before: unlocked now. t1 by playtime. day already counted today.
      expect(unlocked(this, this.player.id)).to.deep.equal(['day1', 'k1', 'k2', 't1']);
      expect(stat(this, this.player.id, 'daysPlayed')).to.equal(5);
      expect(this.currency.balanceOf(this.player.id)).to.equal(570);
    },
  }),

  // ---------------- items ----------------
  createModuleTest({
    name: 'items for an offline player are saved and given once at the next tick while online',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: {
      broadcastUnlocks: false,
      achievements: [ACH({ id: 'v1', name: 'Supporter', stat: 'votes', threshold: 1, rewardItems: [{ item: 'medkit', amount: 2 }] })],
    },
    now: NOW,
    player: { online: false },
    setup: function () {
      this.client.stubs.item.itemControllerFindOne!.callsFake(async () => ({ data: { data: { name: 'Medkit' } } }) as any);
      this.client.stubs.gameserver.gameServerControllerGiveItem!.callsFake(async () => ({ data: { data: {} } }) as any);
    },
    test: async function () {
      ok(await this.runHook('on-vote-cast', { eventData: { voteId: 'x', verified: true } }));
      expect(this.client.stubs.gameserver.gameServerControllerGiveItem!.callCount).to.equal(0);
      expect(rowsLike(this, 'ach_due:v1:')).to.have.length(1);
      // the player comes online
      const pogRow = (this as any).pog;
      pogRow.online = true;
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerSearch!.callsFake(async () => ({ data: { data: [pogRow], meta: {} } }) as any);
      await Promise.all([this.runCronJob('tick'), this.runCronJob('tick')]);
      expect(this.client.stubs.gameserver.gameServerControllerGiveItem!.callCount).to.equal(1);
      expect(rowsLike(this, 'ach_due:v1:')).to.have.length(0);
    },
  }),

  // ---------------- commands ----------------
  createModuleTest({
    name: 'achievements shows points, title and the next goal per stat, one line each',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    setup: function () {
      seedStat(this, this.player.id, 'kills', 6);
      seedUnlock(this, this.player.id, 'k1');
      seedUnlock(this, this.player.id, 'k2');
      seedStat(this, this.player.id, 'playtimeMinutes', 3);
    },
    test: async function () {
      ok(await this.runCommand('achievements'));
      expect(this.pms()).to.deep.equal([
        'Achievements: 2/8 unlocked, 35 points. Title: Hunter.',
        'Kills: 6 - all done!',
        'PvP kills: 0 - next: Duelist (Bronze) at 1 (50 coins)',
        'Deaths: 0 - next: Survivor (Bronze) at 1',
        'Playtime: 3m - next: Regular (Bronze) at 5m (70 coins)',
        'Days played: 0 - next: Loyal (Bronze) at 1 (10 coins)',
        'Votes: 0 - next: Supporter (Bronze) at 2 (30 coins)',
        'coins earned: 0 - next: Earner (Bronze) at 1,000 (200 coins, title Trader)',
        'Type /achievements all for every achievement, /achievements top for the leaderboard.',
      ]);
    },
  }),

  createModuleTest({
    name: 'achievements all lists every achievement with a mark',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: { ...SMALL, achievements: SMALL.achievements.slice(0, 2) },
    now: NOW,
    setup: function () {
      seedUnlock(this, this.player.id, 'k1');
    },
    test: async function () {
      ok(await this.runCommand('achievements', { view: 'all' }));
      expect(this.pms()).to.deep.equal([
        'All achievements (2):',
        '[X] Hunter (Bronze): 3 kills, 10 pts, 100 coins',
        '[ ] Hunter (Silver): 5 kills, 25 pts, 500 coins, title Hunter',
      ]);
    },
  }),

  createModuleTest({
    name: 'achievements top ranks players by points with their title',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: { ...SMALL, leaderboardSize: 1 },
    now: NOW,
    otherPlayers: [{ name: 'Alice' }],
    setup: function () {
      const alice = this.otherPlayers[0]!.player.id;
      seedUnlock(this, alice, 'k1');
      seedUnlock(this, alice, 'k2');
      seedPoints(this, alice, 35);
      seedUnlock(this, this.player.id, 'k1');
      seedPoints(this, this.player.id, 10);
    },
    test: async function () {
      ok(await this.runCommand('achievements', { view: 'top' }));
      expect(this.pms()).to.deep.equal(['Top achievers:', '1. Alice [Hunter] - 35 pts, 2 unlocked', 'You are #2 with 10 pts.']);
    },
  }),

  createModuleTest({
    name: 'achievements with an unknown option explains the options',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    test: async function () {
      const r = await this.runCommand('achievements', { view: 'xyz' });
      expect(this.userError(r)).to.equal('Unknown option "xyz". Use /achievements, /achievements all or /achievements top.');
    },
  }),

  createModuleTest({
    name: 'achievementsreset needs the permission',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    permissions: [],
    otherPlayers: [{ name: 'Alice' }],
    test: async function () {
      const r = await this.runCommand('achievementsreset', { player: this.otherPlayers[0]!.pog });
      expect(this.userError(r)).to.equal('You do not have permission to reset achievements.');
    },
  }),

  createModuleTest({
    name: 'achievementsreset wipes stats and unlocks but keeps owed money',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    permissions: [{ permission: 'ACHIEVEMENTS_MANAGE' }],
    otherPlayers: [{ name: 'Alice' }],
    setup: function () {
      const alice = this.otherPlayers[0]!.player.id;
      seedStat(this, alice, 'kills', 9);
      seedUnlock(this, alice, 'k1');
      this.variables.insert({ key: 'ach_owed', value: '100', gameServerId: this.gameServerId, moduleId: this.moduleId, playerId: alice });
    },
    test: async function () {
      const alice = this.otherPlayers[0]!;
      ok(await this.runCommand('achievementsreset', { player: alice.pog }));
      expect(this.pms()).to.deep.equal(['Reset the achievements of Alice: stats, points and unlocks are gone, rewards can be earned again.']);
      expect(stat(this, alice.player.id, 'kills')).to.equal(0);
      expect(unlocked(this, alice.player.id)).to.deep.equal([]);
      expect(owed(this, alice.player.id)).to.equal(100);
    },
  }),

  createModuleTest({
    name: 'currency earned is net: a bank deposit/withdraw loop never unlocks anything',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      for (let i = 0; i < 5; i++) {
        ok(await this.runHook('on-currency-deducted', { eventData: { amount: 10000 } }));
        ok(await this.runHook('on-currency-added', { eventData: { amount: 10000 } }));
      }
      expect(stat(this, this.player.id, 'currencyEarned')).to.equal(0);
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
      // a shop purchase (not a counted source) does not lower it
      ok(await this.runHook('on-currency-deducted', { eventData: { amount: 300, source: 'shop-purchase' } }));
      ok(await this.runHook('on-currency-added', { eventData: { amount: 1000, source: 'module' } }));
      expect(this.currency.balanceOf(this.player.id)).to.equal(200);
    },
  }),

  createModuleTest({
    name: 'a refused vote count gives the vote gate back, so a redelivered vote still counts once',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      const inc = this.client.stubs.variable.variableControllerIncrement!;
      // call 0 = vote gate (wins), call 1 = votes stat (refused), call 2 = gate given back
      inc.onCall(1).rejects(refused());
      const first = await this.runHook('on-vote-cast', { eventData: { voteId: 'v', verified: true } });
      expect(first.success).to.be.false;
      expect(stat(this, this.player.id, 'votes')).to.equal(0);
      ok(await this.runHook('on-vote-cast', { eventData: { voteId: 'v', verified: true } }));
      ok(await this.runHook('on-vote-cast', { eventData: { voteId: 'v', verified: true } }));
      expect(stat(this, this.player.id, 'votes')).to.equal(1);
    },
  }),

  createModuleTest({
    name: 'an unclear vote count keeps the gate: a redelivered vote is never counted twice',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      const inc = this.client.stubs.variable.variableControllerIncrement!;
      inc.onCall(1).rejects(timeout());
      const first = await this.runHook('on-vote-cast', { eventData: { voteId: 'v', verified: true } });
      expect(first.success).to.be.false;
      ok(await this.runHook('on-vote-cast', { eventData: { voteId: 'v', verified: true } }));
      expect(stat(this, this.player.id, 'votes')).to.equal(0);
      expect(rows(this, 'ach_vote:v')[0]!.value).to.equal('2');
    },
  }),

  createModuleTest({
    name: 'tick repairs a points row that drifted from the unlocks',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: { broadcastUnlocks: false, achievements: SMALL.achievements.slice(0, 2) },
    now: NOW,
    setup: function () {
      seedUnlock(this, this.player.id, 'k1');
      seedUnlock(this, this.player.id, 'k2');
      seedPoints(this, this.player.id, 999);
    },
    test: async function () {
      for (const r of rowsLike(this, 'ach_unlock:')) r.updatedAt = r.createdAt = new Date(NOW.getTime() - 10 * 60000).toISOString();
      ok(await this.runCronJob('tick'));
      expect(points(this, this.player.id)).to.equal(35);
    },
  }),

  createModuleTest({
    name: 'tick leaves points alone while an unlock is fresh (its handler may still be adding them)',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: { broadcastUnlocks: false, achievements: SMALL.achievements.slice(0, 2) },
    now: NOW,
    setup: function () {
      seedUnlock(this, this.player.id, 'k1');
      seedPoints(this, this.player.id, 0);
    },
    test: async function () {
      for (const r of rowsLike(this, 'ach_unlock:')) r.updatedAt = r.createdAt = NOW.toISOString();
      ok(await this.runCronJob('tick'));
      expect(points(this, this.player.id)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'money sent to another player is subtracted from currency earned',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      ok(await this.runHook('on-currency-added', { eventData: { amount: 800, source: 'module' } }));
      ok(await this.runHook('on-currency-deducted', { eventData: { amount: 500, source: 'transfer' } }));
      ok(await this.runHook('on-currency-deducted', { eventData: { amount: 400, source: 'admin' } }));
      expect(stat(this, this.player.id, 'currencyEarned')).to.equal(300);
    },
  }),

  createModuleTest({
    name: 'saved items that keep being refused stop after 10 tries and the player is told',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: { broadcastUnlocks: false, achievements: [] },
    now: NOW,
    setup: function () {
      this.variables.insert({
        key: 'ach_due:v1:1-a',
        value: JSON.stringify({ items: [{ item: 'bad', amount: 1, quality: '' }], tries: 9 }),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
        playerId: this.player.id,
      });
      this.client.stubs.item.itemControllerFindOne!.callsFake(async () => ({ data: { data: { name: 'Bad' } } }) as any);
      this.client.stubs.gameserver.gameServerControllerGiveItem!.rejects(refused());
    },
    test: async function () {
      ok(await this.runCronJob('tick'));
      expect(rowsLike(this, 'ach_due:')).to.have.length(0);
      expect(this.pms()).to.deep.equal(['Some achievement rewards could not be given. Ask an admin.']);
    },
  }),

  createModuleTest({
    name: 'saved items survive a reset: a second save never collides',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: {
      broadcastUnlocks: false,
      achievements: [ACH({ id: 'v1', name: 'Supporter', stat: 'votes', threshold: 1, rewardItems: [{ item: 'medkit', amount: 1 }] })],
    },
    now: NOW,
    player: { online: false },
    permissions: 'ROOT',
    test: async function () {
      ok(await this.runHook('on-vote-cast', { eventData: { voteId: 'a', verified: true } }));
      ok(await this.runCommand('achievementsreset', { player: this.pog }));
      ok(await this.runHook('on-vote-cast', { eventData: { voteId: 'b', verified: true } }));
      expect(rowsLike(this, 'ach_due:v1:')).to.have.length(2);
    },
  }),

  createModuleTest({
    name: 'a refused role reward is saved and given at the next tick',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: {
      broadcastUnlocks: false,
      achievements: [ACH({ id: 'v1', name: 'Supporter', stat: 'votes', threshold: 1, roleId: 'role-1' })],
    },
    now: NOW,
    setup: function () {
      const assign = this.client.stubs.player.playerControllerAssignRole!;
      assign.onFirstCall().rejects(Object.assign(new Error('Request failed with status code 429'), { response: { status: 429 } }));
      assign.callsFake(async () => ({ data: { data: {} } }) as any);
    },
    test: async function () {
      ok(await this.runHook('on-vote-cast', { eventData: { voteId: 'a', verified: true } }));
      expect(this.pms()[0]).to.equal('Achievement unlocked: Supporter! Your role reward is given at the next check while you are online.');
      expect(rowsLike(this, 'ach_due:v1:')).to.have.length(1);
      ok(await this.runCronJob('tick'));
      expect(this.client.stubs.player.playerControllerAssignRole!.callCount).to.equal(2);
      expect(this.client.stubs.player.playerControllerAssignRole!.secondCall.args.slice(0, 2)).to.deep.equal([this.player.id, 'role-1']);
      expect(rowsLike(this, 'ach_due:')).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'entity "player" kills never count as kills (PvP goes through the death hook)',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      ok(await kill(this, 'player'));
      ok(await kill(this, 'minecraft:player'));
      expect(stat(this, this.player.id, 'kills')).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'tick handles many online players in batches, each credited once',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    otherPlayers: Array.from({ length: 11 }, (_, i) => ({ name: `P${i}` })),
    test: async function () {
      await Promise.all([this.runCronJob('tick'), this.runCronJob('tick')]);
      for (const o of [this, ...this.otherPlayers]) {
        expect(stat(this, o.player.id, 'playtimeMinutes')).to.equal(5);
        expect(this.currency.balanceOf(o.player.id)).to.equal(80);
      }
    },
  }),

  createModuleTest({
    name: 'player transfers (economyUtils reason, no source) never count as earned; the sender loses them',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    test: async function () {
      ok(await this.runHook('on-currency-added', { eventData: { amount: 5000, reason: 'Player transfer' } }));
      expect(stat(this, this.player.id, 'currencyEarned')).to.equal(0);
      ok(await this.runHook('on-currency-deducted', { eventData: { amount: 700, reason: 'Player transfer' } }));
      expect(stat(this, this.player.id, 'currencyEarned')).to.equal(-700);
    },
  }),

  createModuleTest({
    name: 'default config (no currencyEarned tiers) stores nothing for currency events',
    module: MODULE,
    settings: ECONOMY_ON,
    now: NOW,
    test: async function () {
      ok(await this.runHook('on-currency-added', { eventData: { amount: 500, source: 'module' } }));
      ok(await this.runHook('on-currency-deducted', { eventData: { amount: 100, source: 'module' } }));
      expect(rowsLike(this, 'ach_')).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'a refused unlock gate pays nothing, sends no PM, and the next tick retries',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    setup: function () {
      seedStat(this, this.player.id, 'kills', 2);
      this.client.stubs.variable.variableControllerIncrement!.onSecondCall().rejects(refused('Request failed with status code 400'));
    },
    test: async function () {
      ok(await kill(this));
      expect(this.pms()).to.deep.equal([]);
      expect(unlocked(this, this.player.id)).to.deep.equal([]);
      ok(await this.runCronJob('tick'));
      expect(unlocked(this, this.player.id)).to.include('k1');
      expect(this.currency.balanceOf(this.player.id)).to.equal(180);
    },
  }),

  createModuleTest({
    name: 'leaderboard recomputes stale points of offline players from the current config',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    otherPlayers: [{ name: 'Alice' }],
    setup: function () {
      const alice = this.otherPlayers[0]!.player.id;
      seedUnlock(this, alice, 'k1');
      seedPoints(this, alice, 500); // stale: k1 is worth 10 now
      seedUnlock(this, this.player.id, 'k2');
      seedPoints(this, this.player.id, 25);
    },
    test: async function () {
      ok(await this.runCommand('achievements', { view: 'top' }));
      expect(this.pms()[1]).to.match(/^1\. .* \[Hunter\] - 25 pts, 1 unlocked$/);
      expect(this.pms()[2]).to.equal('2. Alice - 10 pts, 1 unlocked');
    },
  }),

  createModuleTest({
    name: 'owed money of a player who is gone is kept and costs one call',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: SMALL,
    now: NOW,
    setup: function () {
      this.variables.insert({ key: 'ach_owed', value: '100', gameServerId: this.gameServerId, moduleId: this.moduleId, playerId: 'gone-player' });
    },
    test: async function () {
      ok(await this.runCronJob('tick'));
      expect(owed(this, 'gone-player')).to.equal(100);
      expect(this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.calledWithMatch(this.gameServerId, 'gone-player')).to.be.false;
    },
  }),

  createModuleTest({
    name: 'default config is valid and has Bronze/Silver/Gold for every stat but currency earned',
    module: MODULE,
    settings: ECONOMY_ON,
    test: async function () {
      ok(await this.runCommand('achievements', { view: 'all' }));
      expect(this.pms()).to.have.length(19);
      expect(this.pms()[0]).to.equal('All achievements (18):');
      expect(this.pms().some((l) => l.includes('earned'))).to.be.false;
    },
  }),
];

describe('achievements', () => {
  for (const t of tests) t.run();
});
