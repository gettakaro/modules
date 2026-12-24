import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const ECONOMY_ON = { economyEnabled: 'true', commandPrefix: '/', currencyName: 'coins' };
const ECONOMY_OFF = { economyEnabled: 'false', commandPrefix: '/', currencyName: 'coins' };
const NOW = new Date('2026-12-10T12:02:00.000Z');
const NOW_MS = NOW.getTime();
const DAY = 24 * 60 * 60 * 1000;
const TODAY = '2026-12-10';
const SID = '1-abc';
const KILL_LINE = "GMSG: Player 'Victim' killed by 'Killer'";

// Small numbers: 100 XP per tier, 5 tiers, 10 coins free / 25 premium, tier 5 = 100 / 300.
const SMALL = {
  autoRestart: false,
  xpPerTier: 100,
  tierCount: 5,
  freeCurrency: 10,
  premiumCurrency: 25,
  tiers: [{ tier: 5, freeCurrency: 100, premiumCurrency: 300 }],
  dailyXpCap: 0,
  tierUpBroadcast: 'off',
};

type Season = { id: string; n: number; name: string; startMs: number; endMs: number; endedMs?: number };
const season = (over: Partial<Season> = {}): Season => ({
  id: SID,
  n: 1,
  name: 'Season 1',
  startMs: NOW_MS - 5 * DAY,
  endMs: NOW_MS + 25 * DAY,
  ...over,
});

const scope = (t: ModuleTest) => ({ gameServerId: t.gameServerId, moduleId: t.moduleId });
function seedState(t: ModuleTest, state: Record<string, unknown> = {}) {
  const value = { current: season(), previous: null, stopped: false, count: 1, token: 'seed', ...state };
  t.variables.insert({ key: 'sp_season', value: JSON.stringify(value), ...scope(t) });
}
const seedXp = (t: ModuleTest, playerId: string, value: number, sid = SID) =>
  t.variables.insert({ key: `sp_xp:${sid}`, value: String(value), playerId, ...scope(t) });
/** Marks tiers 1..`tiers` of one track as claimed. */
const seedClaimed = (t: ModuleTest, playerId: string, tiers: number, track: 'f' | 'p', sid = SID) =>
  t.variables.insert({ key: `sp_claimed:${sid}:${track}`, value: String(tiers), playerId, ...scope(t) });
const claimed = (t: ModuleTest, playerId: string, track: 'f' | 'p', sid = SID) => num(t, `sp_claimed:${sid}:${track}`, playerId);
const pending = (t: ModuleTest) => rowsLike(t, 'sp_pending:').map((r) => JSON.parse(r.value));
const seedRow = (t: ModuleTest, key: string, value: string, playerId?: string) =>
  t.variables.insert({ key, value, ...(playerId ? { playerId } : {}), ...scope(t) });

const state = (t: ModuleTest) => JSON.parse(t.variables.all.find((r) => r.key === 'sp_season')!.value);
const num = (t: ModuleTest, key: string, playerId: string) => {
  const r = t.variables.all.find((v) => v.key === key && v.playerId === playerId);
  return r ? Number(r.value) : 0;
};
const xp = (t: ModuleTest, playerId: string, sid = SID) => num(t, `sp_xp:${sid}`, playerId);
const rowsLike = (t: ModuleTest, prefix: string) => t.variables.all.filter((r) => r.key.startsWith(prefix));
const broadcasts = (t: ModuleTest) => t.messages.filter((m: any) => m.recipientGameId === undefined).map((m) => m.message);
const balance = (t: ModuleTest, playerId = t.player.id) => t.currency.balanceOf(playerId);

function refused(message = 'Request failed with status code 400') {
  return Object.assign(new Error(message), { response: { status: 400 } });
}
function timeout() {
  return new Error('timeout of 10000ms exceeded');
}

const kill = (t: ModuleTest, entity = 'zombieArlene') => t.runHook('on-entity-killed', { eventData: { entity } });
const ok = (r: { success: boolean; logs: unknown }) => expect(r.success, JSON.stringify(r.logs)).to.be.true;
const failed = (t: ModuleTest, r: { success: boolean }) => {
  expect(r.success).to.be.false;
  return t.userError(r as any) ?? '';
};
const addCurrency = (t: ModuleTest) => t.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!;
const giveItem = (t: ModuleTest) => t.client.stubs.gameserver.gameServerControllerGiveItem!;
const itemNames = (t: ModuleTest) =>
  t.client.stubs.item.itemControllerFindOne!.callsFake(async (id: string) => ({ data: { data: { id, name: id.replace('minecraft:', '') } } }) as any);

const base = { module: MODULE, settings: ECONOMY_ON, now: NOW };

const tests = [
  // ---------------- season control ----------------
  createModuleTest({
    ...base,
    name: 'no season: clear message, no XP counted, nothing to claim',
    userConfig: SMALL,
    test: async function () {
      ok(await this.runCommand('pass'));
      expect(this.pms()).to.deep.equal(['No season is running right now. Season XP is not counted until the next season starts.']);
      ok(await kill(this));
      ok(await this.runHook('on-join', { eventData: {} }));
      ok(await this.runCronJob('tick'));
      expect(rowsLike(this, 'sp_xp:')).to.have.length(0);
      expect(rowsLike(this, 'sp_season')).to.have.length(0);
      expect(failed(this, await this.runCommand('passclaim'))).to.equal('No season is running right now, so there is nothing to claim.');
      expect(failed(this, await this.runCommand('passtop'))).to.equal('No season has been played yet.');
    },
  }),

  createModuleTest({
    ...base,
    name: 'default config: the cron starts the first season by itself, once',
    test: async function () {
      const both = await Promise.all([this.runCronJob('tick'), this.runCronJob('tick')]);
      for (const r of both) ok(r);
      ok(await this.runCronJob('tick'));
      const s = state(this);
      expect(s.current.name).to.equal('Season 1');
      expect(s.current.endMs - s.current.startMs).to.equal(30 * DAY);
      expect(s.count).to.equal(1);
      expect(broadcasts(this)).to.deep.equal(['Season 1 has started! Play to earn XP and climb 20 reward tiers in 30 days. Type /pass']);
    },
  }),

  createModuleTest({
    ...base,
    name: 'seasonstart: starts once, refuses while running, takes a length, needs the manage permission',
    userConfig: { ...SMALL, seasonName: 'Winter pass' },
    test: async function () {
      expect(failed(this, await this.runCommand('seasonstart', { days: 400 }))).to.match(/whole number of days from 1 to 365/);
      expect(failed(this, await this.runCommand('seasonstart', { days: 1.5 }))).to.match(/whole number of days/);
      ok(await this.runCommand('seasonstart', { days: 7 }));
      expect(state(this).current.endMs - NOW_MS).to.equal(7 * DAY);
      expect(broadcasts(this)).to.deep.equal(['Winter pass has started! Play to earn XP and climb 5 reward tiers in 7 days. Type /pass']);
      expect(this.pms()).to.deep.equal(['Winter pass started. It ends in 7d.']);
      expect(failed(this, await this.runCommand('seasonstart'))).to.equal('Winter pass is already running (ends in 7d). End it first with /seasonend');
      expect(state(this).count).to.equal(1);
    },
  }),

  createModuleTest({
    ...base,
    name: 'two seasonstart commands at the same moment start exactly one season',
    userConfig: SMALL,
    test: async function () {
      const results = await Promise.all([this.runCommand('seasonstart'), this.runCommand('seasonstart')]);
      expect(results.filter((r) => r.success)).to.have.length(1);
      expect(state(this).count).to.equal(1);
      expect(broadcasts(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    ...base,
    name: 'admin commands are refused without the manage permission',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
    },
    test: async function () {
      expect(failed(this, await this.runCommand('seasonstart'))).to.equal('You do not have permission to start a season.');
      expect(failed(this, await this.runCommand('seasonend'))).to.equal('You do not have permission to end a season.');
      expect(failed(this, await this.runCommand('passxp', { player: this.pog, amount: 500 }))).to.equal(
        'You do not have permission to change season XP.',
      );
      expect(state(this).current.id).to.equal(SID);
      expect(xp(this, this.player.id)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'seasonend: announces the top players, keeps the season off until seasonstart',
    userConfig: { ...SMALL, autoRestart: true },
    otherPlayers: [{ name: 'Bob' }, { name: 'Carol' }, { name: 'Dave' }],
    setup: function () {
      seedState(this);
      seedXp(this, this.otherPlayers[0]!.player.id, 450);
      seedXp(this, this.otherPlayers[1]!.player.id, 120);
      seedXp(this, this.otherPlayers[2]!.player.id, 990);
      seedXp(this, this.player.id, 30);
    },
    test: async function () {
      ok(await this.runCommand('seasonend'));
      expect(broadcasts(this)).to.deep.equal([
        'Season 1 is over! Top players: 1. Dave (tier 5), 2. Bob (tier 4), 3. Carol (tier 1)',
        'Unclaimed rewards of Season 1 can be claimed with /passclaim for 7 more days.',
      ]);
      expect(this.pms()).to.deep.equal(['Season 1 ended. Start the next season with /seasonstart']);
      const s = state(this);
      expect(s.current).to.equal(null);
      expect(s.stopped).to.equal(true);
      expect(s.previous.endedMs).to.equal(NOW_MS);
      // Auto restart is on, but a season ended by hand stays off.
      ok(await this.runCronJob('tick'));
      expect(state(this).current).to.equal(null);
      expect(failed(this, await this.runCommand('seasonend'))).to.equal('No season is running. Start one with /seasonstart');
      // Nothing was deleted: the old rows expire by themselves.
      expect(rowsLike(this, `sp_xp:${SID}`)).to.have.length(4);
      ok(await this.runCommand('seasonstart'));
      expect(state(this).current.name).to.equal('Season 2');
    },
  }),

  // ---------------- rollover ----------------
  createModuleTest({
    ...base,
    name: 'rollover: the cron ends a season whose time is up and starts the next; old progress does not leak',
    userConfig: { ...SMALL, autoRestart: true, mobKillXp: 2, dailyLoginXp: 0, playtimeXp: 0 },
    setup: function () {
      seedState(this, { current: season({ endMs: NOW_MS - 1000 }) });
      seedXp(this, this.player.id, 250);
      seedClaimed(this, this.player.id, 1, 'f');
    },
    test: async function () {
      ok(await this.runCronJob('tick'));
      const s = state(this);
      expect(s.previous.id).to.equal(SID);
      expect(s.previous.endedMs).to.equal(NOW_MS);
      expect(s.current.name).to.equal('Season 2');
      expect(s.current.id).to.not.equal(SID);
      expect(s.count).to.equal(2);
      expect(broadcasts(this)).to.deep.equal([
        `Season 1 is over! Top players: 1. ${this.player.name} (tier 2)`,
        'Unclaimed rewards of Season 1 can be claimed with /passclaim for 7 more days.',
        'Season 2 has started! Play to earn XP and climb 5 reward tiers in 30 days. Type /pass',
      ]);
      // New season starts from zero; XP now goes to the new season only.
      ok(await kill(this));
      expect(xp(this, this.player.id, s.current.id)).to.equal(2);
      expect(xp(this, this.player.id)).to.equal(250);
      ok(await this.runCommand('pass'));
      expect(this.pms()[0]).to.equal('Season 2: tier 0/5, 2 XP. 98 XP to tier 1. Ends in 30d.');
      expect(this.pms()[2]).to.equal('Rewards to claim: 3. Type /passclaim');
      // Rewards reached in the old season can still be claimed (tier 1 free was claimed before).
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(10 + 25 + 25);
      expect(this.pms()[3]).to.equal('Claimed 3 rewards (tiers 1-2): 60 coins.');
      expect(failed(this, await this.runCommand('passclaim'))).to.equal('Nothing to claim right now. Earn XP to reach the next tier: /pass');
      expect(balance(this)).to.equal(60);
    },
  }),

  createModuleTest({
    ...base,
    name: 'rollover without auto restart: season ends, no XP is counted after it',
    userConfig: SMALL,
    setup: function () {
      seedState(this, { current: season({ endMs: NOW_MS }) });
    },
    test: async function () {
      ok(await this.runCronJob('tick'));
      expect(state(this).current).to.equal(null);
      expect(state(this).stopped).to.equal(false);
      expect(broadcasts(this)[0]).to.equal('Season 1 is over!');
      ok(await kill(this));
      expect(rowsLike(this, 'sp_xp:')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a rollover racing seasonend ends the season exactly once',
    userConfig: { ...SMALL, autoRestart: true },
    setup: function () {
      seedState(this, { current: season({ endMs: NOW_MS - 1000 }) });
    },
    test: async function () {
      await Promise.all([this.runCronJob('tick'), this.runCommand('seasonend')]);
      expect(broadcasts(this).filter((m) => m.startsWith('Season 1 is over'))).to.have.length(1);
      const s = state(this);
      expect(s.previous.id).to.equal(SID);
      expect(s.count).to.be.at.most(2);
    },
  }),

  createModuleTest({
    ...base,
    name: 'after the claim window the old season pays nothing',
    userConfig: SMALL,
    setup: function () {
      seedState(this, { current: null, previous: season({ endMs: NOW_MS - 8 * DAY, endedMs: NOW_MS - 8 * DAY }) });
      seedXp(this, this.player.id, 500);
    },
    test: async function () {
      expect(failed(this, await this.runCommand('passclaim'))).to.equal('No season is running right now, so there is nothing to claim.');
      expect(balance(this)).to.equal(0);
      ok(await this.runCommand('pass'));
      expect(this.pms()).to.have.length(1);
    },
  }),

  createModuleTest({
    ...base,
    name: 'between seasons: pass points at the claim window, passtop shows the final standings',
    userConfig: SMALL,
    setup: function () {
      seedState(this, { current: null, previous: season({ endMs: NOW_MS - DAY, endedMs: NOW_MS - DAY }) });
      seedXp(this, this.player.id, 200);
    },
    test: async function () {
      ok(await this.runCommand('pass'));
      expect(this.pms()[1]).to.equal('You have 4 unclaimed rewards from Season 1. Type /passclaim (6d left).');
      ok(await this.runCommand('passtop'));
      expect(this.pms()[2]).to.equal('Final standings of Season 1, page 1/1:');
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(70);
    },
  }),

  // ---------------- XP sources ----------------
  createModuleTest({
    ...base,
    name: 'mob kills give XP; filter, player entities and chat-like events never count',
    userConfig: { ...SMALL, mobKillXp: 3, killEntityFilter: 'zombie, wolf' },
    setup: function () {
      seedState(this);
    },
    test: async function () {
      ok(await kill(this));
      ok(await kill(this, 'animalWolf'));
      ok(await kill(this, 'animalChicken'));
      ok(await kill(this, 'player'));
      ok(await kill(this, 'minecraft:player'));
      ok(await this.runHook('on-entity-killed', { eventData: { entity: 'zombie', msg: "Chat (from 'Steam_1', entity id '5', to 'Global'): 'Me': killed zombie" } }));
      ok(await this.runHook('on-entity-killed', { eventData: { entity: 'zombie' }, withPlayer: false }));
      expect(xp(this, this.player.id)).to.equal(6);
    },
  }),

  createModuleTest({
    ...base,
    name: 'XP multiplier permission multiplies earned XP (count 3)',
    userConfig: { ...SMALL, mobKillXp: 2 },
    permissions: [{ permission: 'SEASON_PASS_XP_MULTIPLIER', count: 3 }],
    setup: function () {
      seedState(this);
    },
    test: async function () {
      ok(await kill(this));
      expect(xp(this, this.player.id)).to.equal(6);
    },
  }),

  createModuleTest({
    ...base,
    name: 'daily limit: 30 kills at the same moment never pass the limit, the player is told once',
    userConfig: { ...SMALL, mobKillXp: 3, dailyXpCap: 20 },
    setup: function () {
      seedState(this);
    },
    test: async function () {
      const results = await Promise.all(Array.from({ length: 30 }, () => kill(this)));
      for (const r of results) ok(r);
      expect(xp(this, this.player.id)).to.equal(20);
      expect(this.pms()).to.deep.equal(["You reached today's season XP limit (20 XP). More XP after the daily reset."]);
      ok(await this.runCommand('pass'));
      expect(this.pms()[2]).to.equal('Today: 20/20 XP. Premium pass: active. Rewards: /passrewards');
    },
  }),

  createModuleTest({
    ...base,
    name: 'kills racing the playtime cron lose no XP (atomic adds)',
    userConfig: { ...SMALL, mobKillXp: 2, playtimeXp: 10, playtimeMinutes: 5, dailyLoginXp: 0 },
    setup: function () {
      seedState(this);
    },
    test: async function () {
      const results = await Promise.all([...Array.from({ length: 20 }, () => kill(this)), this.runCronJob('tick'), this.runCronJob('tick')]);
      for (const r of results) ok(r);
      expect(xp(this, this.player.id)).to.equal(20 * 2 + 10);
      expect(rowsLike(this, 'sp_xp:')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...base,
    name: 'playtime: every online player gets XP when a playtime block ends, offline players get nothing',
    userConfig: { ...SMALL, playtimeXp: 10, playtimeMinutes: 10, dailyLoginXp: 0 },
    otherPlayers: [{ name: 'Online' }, { name: 'Offline', online: false }],
    setup: function () {
      seedState(this);
    },
    test: async function () {
      // 12:02, no earlier run: the 10-minute block that ended at 12:00 is paid once.
      const both = await Promise.all([this.runCronJob('tick'), this.runCronJob('tick')]);
      for (const r of both) ok(r);
      expect(xp(this, this.player.id)).to.equal(10);
      expect(xp(this, this.otherPlayers[0]!.player.id)).to.equal(10);
      expect(xp(this, this.otherPlayers[1]!.player.id)).to.equal(0);
      // One XP row per player, no other per-player rows.
      expect(this.variables.all.filter((r) => r.playerId).map((r) => r.key)).to.deep.equal([`sp_xp:${SID}`, `sp_xp:${SID}`]);
    },
  }),

  createModuleTest({
    ...base,
    name: 'playtime: a run that ends no block pays nothing; a long gap is capped at 15 minutes',
    userConfig: { ...SMALL, playtimeXp: 10, playtimeMinutes: 10, dailyLoginXp: 0 },
    setup: function () {
      seedState(this);
      // Last run at 12:01: no 10-minute boundary between 12:01 and 12:02.
      seedRow(this, 'sp_lasttick', String(NOW_MS - 60000));
    },
    test: async function () {
      ok(await this.runCronJob('tick'));
      expect(xp(this, this.player.id)).to.equal(0);
      // Last run 3 hours ago (server was down): only the last 15 minutes count = 2 blocks (11:50, 12:00), not 18.
      const tick = this.variables.all.find((r) => r.key === 'sp_lasttick')!;
      tick.value = String(NOW_MS - 3 * 3600000);
      for (const r of rowsLike(this, 'sp_tick:')) this.variables.delete(r.id, NOW);
      ok(await this.runCronJob('tick'));
      expect(xp(this, this.player.id)).to.equal(20);
    },
  }),

  createModuleTest({
    ...base,
    name: 'cron with 60 online players stays in small batches and credits everyone',
    userConfig: { ...SMALL, playtimeXp: 10, playtimeMinutes: 5, dailyLoginXp: 0 },
    otherPlayers: Array.from({ length: 59 }, (_, i) => ({ name: `P${i}` })),
    setup: function () {
      seedState(this);
    },
    test: async function () {
      ok(await this.runCronJob('tick'));
      expect(rowsLike(this, 'sp_xp:')).to.have.length(60);
      expect(rowsLike(this, 'sp_xp:').every((r) => r.value === '10')).to.be.true;
    },
  }),

  createModuleTest({
    ...base,
    name: 'daily login XP: once per day, also when two joins race',
    userConfig: { ...SMALL, dailyLoginXp: 50 },
    setup: function () {
      seedState(this);
    },
    test: async function () {
      const both = await Promise.all([this.runHook('on-join', { eventData: {} }), this.runHook('on-join', { eventData: {} })]);
      for (const r of both) ok(r);
      ok(await this.runHook('on-join', { eventData: {} }));
      expect(xp(this, this.player.id)).to.equal(50);
      expect(num(this, `sp_login:${SID}:${TODAY}`, this.player.id)).to.be.at.least(1);
    },
  }),

  createModuleTest({
    ...base,
    name: 'PvP kill from the death event: XP for the attacker, once per victim per cooldown, never for a self-kill',
    userConfig: { ...SMALL, pvpKillXp: 25 },
    otherPlayers: [{ name: 'Killer' }],
    setup: function () {
      seedState(this);
    },
    test: async function () {
      const killer = this.otherPlayers[0]!;
      const event = { player: { gameId: this.pog.gameId }, attacker: { gameId: killer.pog.gameId } };
      const both = await Promise.all([this.runHook('on-player-death', { eventData: event }), this.runHook('on-player-death', { eventData: event })]);
      for (const r of both) ok(r);
      ok(await this.runHook('on-player-death', { eventData: event }));
      ok(await this.runHook('on-player-death', { eventData: { player: { gameId: this.pog.gameId }, attacker: { gameId: this.pog.gameId } } }));
      ok(await this.runHook('on-player-death', { eventData: { player: { gameId: this.pog.gameId }, attacker: { gameId: 'nobody' } } }));
      ok(await this.runHook('on-player-death', { eventData: {} }));
      expect(xp(this, killer.player.id)).to.equal(25);
      expect(xp(this, this.player.id)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'PvP kill from the server log (7 Days to Die): real line counts, a chat line with the same text never does',
    userConfig: { ...SMALL, pvpKillXp: 25 },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    setup: function () {
      seedState(this);
    },
    test: async function () {
      const killer = this.otherPlayers[0]!;
      const log = (msg: string) => this.runHook('on-kill-log', { eventData: { msg }, withPlayer: false });
      ok(await log(`Chat (from 'Steam_1', entity id '171', to 'Global'): 'Killer': ${KILL_LINE}`));
      ok(await log(`2026-12-10T12:00:00 123.4 INF Chat handled by mod 'CSMM Patrons': Chat (from 'Steam_1', entity id '171', to 'Global'): 'Killer': ${KILL_LINE}`));
      ok(await log(`something before ${KILL_LINE}`));
      ok(await log("GMSG: Player 'Killer' killed by 'Killer'"));
      ok(await log("GMSG: Player 'Victim' killed by 'Stranger'"));
      expect(xp(this, killer.player.id)).to.equal(0);
      ok(await log(`2026-12-10T12:00:00 123.4 INF ${KILL_LINE}`));
      expect(xp(this, killer.player.id)).to.equal(25);
      // Same victim again inside the cooldown: nothing.
      ok(await log(KILL_LINE));
      expect(xp(this, killer.player.id)).to.equal(25);
      expect(xp(this, this.player.id)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'PvP log line with two online players of one name is not counted',
    userConfig: { ...SMALL, pvpKillXp: 25 },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }, { name: 'Killer' }],
    setup: function () {
      seedState(this);
    },
    test: async function () {
      ok(await this.runHook('on-kill-log', { eventData: { msg: KILL_LINE }, withPlayer: false }));
      expect(rowsLike(this, 'sp_xp:')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'use permission required: players without it earn nothing and cannot use the commands',
    userConfig: { ...SMALL, requirePermission: true, mobKillXp: 5, dailyLoginXp: 50 },
    permissions: [],
    setup: function () {
      seedState(this);
    },
    test: async function () {
      ok(await kill(this));
      ok(await this.runHook('on-join', { eventData: {} }));
      ok(await this.runCronJob('tick'));
      expect(rowsLike(this, 'sp_xp:')).to.have.length(0);
      for (const cmd of ['pass', 'passclaim', 'passrewards', 'passtop']) {
        expect(failed(this, await this.runCommand(cmd))).to.equal('You do not have permission to use the season pass.');
      }
    },
  }),

  createModuleTest({
    ...base,
    name: 'use permission required: a player with it earns XP',
    userConfig: { ...SMALL, requirePermission: true, mobKillXp: 5 },
    permissions: [{ permission: 'SEASON_PASS_USE' }],
    setup: function () {
      seedState(this);
    },
    test: async function () {
      ok(await kill(this));
      expect(xp(this, this.player.id)).to.equal(5);
      ok(await this.runCommand('pass'));
      expect(this.pms()[1]).to.equal('Premium pass: not active. Rewards: /passrewards');
    },
  }),

  // ---------------- tiers ----------------
  createModuleTest({
    ...base,
    name: 'tier-up: the player gets a PM, the last tier is broadcast',
    userConfig: { ...SMALL, mobKillXp: 60, tierUpBroadcast: 'lastTier' },
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 350);
    },
    test: async function () {
      ok(await kill(this));
      expect(this.pms()).to.deep.equal(['You reached tier 4 of Season 1! Type /passclaim to get your reward.']);
      expect(broadcasts(this)).to.deep.equal([]);
      ok(await kill(this));
      ok(await kill(this));
      expect(this.pms()[1]).to.equal('You reached tier 5 of Season 1! Type /passclaim to get your reward.');
      expect(broadcasts(this)).to.deep.equal([`${this.player.name} completed all 5 tiers of Season 1!`]);
      // Past the last tier: XP still counts, no more tier messages.
      ok(await kill(this));
      expect(xp(this, this.player.id)).to.equal(590);
      expect(this.pms()).to.have.length(2);
      ok(await this.runCommand('pass'));
      expect(this.pms()[2]).to.equal('Season 1: tier 5/5, 590 XP. Top tier reached. Ends in 25d.');
    },
  }),

  createModuleTest({
    ...base,
    name: 'pass: tier, XP to the next tier, time left, rewards to claim',
    userConfig: { ...SMALL, dailyXpCap: 1000 },
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 240);
      seedRow(this, `sp_day:${SID}:${TODAY}`, '40', this.player.id);
    },
    test: async function () {
      ok(await this.runCommand('pass'));
      expect(this.pms()).to.deep.equal([
        'Season 1: tier 2/5, 240 XP. 60 XP to tier 3. Ends in 25d.',
        'Today: 40/1,000 XP. Premium pass: not active. Rewards: /passrewards',
        'Rewards to claim: 2. Type /passclaim',
      ]);
      ok(await this.runCommand('passclaim'));
      ok(await this.runCommand('pass'));
      expect(this.pms()[6]).to.equal('2 premium rewards are waiting for you: get the premium pass to claim them.');
    },
  }),

  // ---------------- claims ----------------
  createModuleTest({
    ...base,
    name: 'passclaim: free track only without the premium permission, each reward once',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 320);
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(30);
      expect(this.pms()).to.deep.equal(['Claimed 3 rewards (tiers 1-3): 30 coins.']);
      expect(addCurrency(this).firstCall.args[2]).to.deep.equal({ currency: 10, source: 'reward', reason: 'Season pass: Season 1 tier 1 free' });
      expect(claimed(this, this.player.id, 'f')).to.equal(3);
      expect(claimed(this, this.player.id, 'p')).to.equal(0);
      expect(failed(this, await this.runCommand('passclaim'))).to.equal(
        'Nothing to claim. 3 premium rewards are waiting: get the premium pass to claim them.',
      );
      expect(balance(this)).to.equal(30);
      // The claim lock is released after every command.
      expect(rowsLike(this, 'sp_claimlock')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'passclaim: premium players get both tracks, the custom last tier replaces the defaults',
    userConfig: SMALL,
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 9999);
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(4 * 10 + 4 * 25 + 100 + 300);
      expect(this.pms()).to.deep.equal(['Claimed 10 rewards (tiers 1-5): 540 coins.']);
      // Two claim rows per player per season, however many tiers there are.
      expect(rowsLike(this, 'sp_claimed:').map((r) => r.value)).to.deep.equal(['5', '5']);
    },
  }),

  createModuleTest({
    ...base,
    name: 'five passclaim commands at the same moment pay every reward exactly once',
    userConfig: SMALL,
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 500);
    },
    test: async function () {
      const results = await Promise.all(Array.from({ length: 5 }, () => this.runCommand('passclaim')));
      expect(results.filter((r) => r.success)).to.have.length(1);
      expect(this.userError(results.find((r) => !r.success)!)).to.equal('Your last claim is still running. Try again in a few seconds.');
      expect(balance(this)).to.equal(540);
      expect(addCurrency(this).callCount).to.equal(10);
      ok(await this.runCommand('passxp', { player: this.pog, amount: -500 }));
      ok(await this.runCommand('passxp', { player: this.pog, amount: 500 }));
      // XP taken away and earned again: the tiers were claimed, nothing is paid twice.
      expect(failed(this, await this.runCommand('passclaim'))).to.match(/^Nothing to claim right now/);
      expect(balance(this)).to.equal(540);
    },
  }),

  createModuleTest({
    ...base,
    name: 'without the lock (it expired): racing claims still pay every tier once and give back what they overshoot',
    userConfig: SMALL,
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 300);
      // Break the lock: every command sees it as free.
      const inc = this.client.stubs.variable.variableControllerIncrement!;
      const store = this.variables;
      inc.callsFake(async (input: any) => {
        if (input.key === 'sp_claimlock') return { data: { data: { id: 'no-lock', key: input.key, value: '1' } } } as any;
        return { data: { data: { ...store.increment(input, NOW) } } } as any;
      });
      this.client.stubs.variable.variableControllerDelete!.callsFake(async (id: string) => {
        if (id !== 'no-lock') store.delete(id, NOW);
        return { data: {} } as any;
      });
    },
    test: async function () {
      const results = await Promise.all(Array.from({ length: 4 }, () => this.runCommand('passclaim')));
      expect(results.some((r) => r.success), JSON.stringify(results.map((r) => r.logs))).to.be.true;
      expect(balance(this)).to.equal(3 * 10 + 3 * 25);
      expect(addCurrency(this).callCount).to.equal(6);
      expect(claimed(this, this.player.id, 'f')).to.equal(3);
      expect(claimed(this, this.player.id, 'p')).to.equal(3);
    },
  }),

  createModuleTest({
    ...base,
    name: 'premium bought mid-season: premium rewards of tiers already reached can be claimed',
    userConfig: SMALL,
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 300);
      seedClaimed(this, this.player.id, 3, 'f');
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(75);
      expect(this.pms()).to.deep.equal(['Claimed 3 rewards (tiers 1-3): 75 coins.']);
    },
  }),

  createModuleTest({
    ...base,
    name: 'at most 10 rewards per command, the rest with the next command',
    userConfig: { ...SMALL, tierCount: 8, tiers: [] },
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 800);
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal(['Claimed 10 rewards (tiers 1-8): 130 coins.', '6 more rewards to claim: type /passclaim again.']);
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(8 * 35);
      expect(this.pms()[2]).to.equal('Claimed 6 rewards (tiers 3-8): 150 coins.');
    },
  }),

  createModuleTest({
    ...base,
    name: 'tiers without a reward are passed silently and never block the next tier',
    userConfig: { ...SMALL, freeCurrency: 0, premiumCurrency: 0, tiers: [{ tier: 3, freeCurrency: 40, premiumCurrency: 0 }] },
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 400);
    },
    test: async function () {
      ok(await this.runCommand('pass'));
      expect(this.pms()[2]).to.equal('Rewards to claim: 1. Type /passclaim');
      ok(await this.runCommand('passclaim'));
      expect(this.pms()[3]).to.equal('Claimed 1 reward (tier 3): 40 coins.');
      expect(balance(this)).to.equal(40);
      expect(failed(this, await this.runCommand('passclaim'))).to.match(/^Nothing to claim right now/);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a refused payout is saved and paid with the next passclaim; nothing is paid twice',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 200);
      addCurrency(this).onFirstCall().rejects(refused());
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(10);
      expect(this.pms()).to.deep.equal([
        'Claimed 2 rewards (tiers 1-2): 10 coins.',
        '1 reward could not be delivered now and is saved for you. Type /passclaim again later.',
      ]);
      expect(pending(this)).to.deep.equal([{ currency: 10, tries: 0, why: 'Season 1 tier 1 free' }]);
      ok(await this.runCommand('pass'));
      expect(this.pms()[4]).to.equal('Rewards to claim: 1. Type /passclaim');
      // Two retries at the same moment pay the saved reward once.
      await Promise.all([this.runCommand('passclaim'), this.runCommand('passclaim')]);
      expect(balance(this)).to.equal(20);
      expect(this.pms()).to.include('Saved rewards delivered: 10 coins.');
      expect(pending(this)).to.deep.equal([]);
      expect(failed(this, await this.runCommand('passclaim'))).to.match(/^Nothing to claim/);
      expect(balance(this)).to.equal(20);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a payout with no clear answer stays claimed and is never paid again',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 100);
      addCurrency(this).onFirstCall().rejects(timeout());
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal(['Claimed 1 reward (tier 1).', 'Some rewards may not have arrived. Please ask an admin.']);
      expect(claimed(this, this.player.id, 'f')).to.equal(1);
      expect(pending(this)).to.deep.equal([]);
      expect(failed(this, await this.runCommand('passclaim'))).to.match(/^Nothing to claim/);
      expect(addCurrency(this).callCount).to.equal(1);
      expect(balance(this)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'an unclear claim counter pays nothing; a refused one pays nothing and can be retried',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 200);
      const inc = this.client.stubs.variable.variableControllerIncrement!;
      // Call 1 is the claim lock; call 2 is the first claim counter.
      inc.onSecondCall().rejects(timeout());
      // Next command: call 3 = lock, call 4 = claim counter.
      inc.onCall(3).rejects(refused());
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal(['Some rewards may not have arrived. Please ask an admin.']);
      ok(await this.runCommand('passclaim'));
      expect(this.pms()[1]).to.equal('Claiming did not work right now. Nothing was lost: try again in a moment.');
      expect(addCurrency(this).callCount).to.equal(0);
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(20);
    },
  }),

  createModuleTest({
    ...base,
    name: 'economy off: currency rewards are saved (not lost) and paid once the economy is on; items are still given',
    settings: ECONOMY_OFF,
    userConfig: { ...SMALL, tiers: [{ tier: 2, freeCurrency: 0, freeItems: [{ item: 'minecraft:diamond', amount: 2 }], premiumCurrency: 0 }] },
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 200);
      itemNames(this);
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal([
        'Claimed 2 rewards (tiers 1-2): 2x diamond.',
        '1 coins reward is saved for you: the economy is off on this server. Ask an admin, then type /passclaim',
      ]);
      expect(giveItem(this).firstCall.args[2]).to.deep.equal({ name: 'minecraft:diamond', amount: 2, quality: '' });
      // Still off: the saved reward waits, untouched.
      ok(await this.runCommand('passclaim'));
      expect(this.pms()[2]).to.equal('1 coins reward is saved for you: the economy is off on this server. Ask an admin, then type /passclaim');
      expect(addCurrency(this).callCount).to.equal(0);
      expect(pending(this)).to.deep.equal([{ currency: 10, tries: 0, why: 'Season 1 tier 1 free' }]);
      this.client.stubs.settings.settingsControllerGetOne!.callsFake(async (key: string) => ({
        data: { data: { key, value: (ECONOMY_ON as Record<string, string>)[key] } },
      }) as any);
      ok(await this.runCommand('passclaim'));
      expect(this.pms()[3]).to.equal('Saved rewards delivered: 10 coins.');
      expect(balance(this)).to.equal(10);
      expect(pending(this)).to.deep.equal([]);
    },
  }),

  createModuleTest({
    ...base,
    name: 'items: a refused item is saved and retried with the next passclaim; an unclear one is never given again',
    userConfig: {
      ...SMALL,
      tiers: [
        {
          tier: 1,
          freeCurrency: 5,
          freeItems: [
            { item: 'minecraft:diamond', amount: 2 },
            { item: 'gunPistol', amount: 1, quality: '5' },
            { item: 'minecraft:bread', amount: 8 },
          ],
          premiumCurrency: 0,
        },
      ],
    },
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 100);
      itemNames(this);
      const give = giveItem(this);
      give.onFirstCall().rejects(refused());
      give.onSecondCall().rejects(timeout());
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(5);
      expect(this.pms()).to.deep.equal([
        'Claimed 1 reward (tier 1): 5 coins, 8x bread.',
        '1 reward could not be delivered now and is saved for you. Type /passclaim again later.',
        'Some rewards may not have arrived. Please ask an admin.',
      ]);
      expect(giveItem(this).secondCall.args[2]).to.deep.equal({ name: 'gunPistol', amount: 1, quality: '5' });
      expect(rowsLike(this, 'sp_pending:')).to.have.length(1);
      ok(await this.runCommand('pass'));
      expect(this.pms()[5]).to.equal('Rewards to claim: 1. Type /passclaim');
      // Two retries at the same moment deliver the saved item once.
      await Promise.all([this.runCommand('passclaim'), this.runCommand('passclaim')]);
      expect(rowsLike(this, 'sp_pending:')).to.have.length(0);
      expect(giveItem(this).callCount).to.equal(4);
      expect(this.pms()).to.include('Saved rewards delivered: 2x diamond.');
      expect(balance(this)).to.equal(5);
    },
  }),

  createModuleTest({
    ...base,
    name: 'items that keep failing stay saved (game cannot give items): clear message, nothing lost',
    userConfig: { ...SMALL, tiers: [{ tier: 1, freeCurrency: 0, freeItems: [{ item: 'medkit', amount: 1 }], premiumCurrency: 0 }] },
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 100);
      giveItem(this).rejects(refused());
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal([
        'Claimed 1 reward (tier 1).',
        '1 reward could not be delivered now and is saved for you. Type /passclaim again later.',
        '1 reward could not be delivered now and is saved for you. Type /passclaim again later.',
      ]);
      expect(pending(this)).to.deep.equal([{ items: [{ item: 'medkit', amount: 1, quality: '' }], tries: 1, why: 'Season 1 tier 1 free' }]);
      ok(await this.runHook('on-join', { eventData: {} }));
      expect(this.pms()[3]).to.equal('You have 1 season pass reward to claim. Type /passclaim');
    },
  }),

  // ---------------- lists ----------------
  createModuleTest({
    ...base,
    name: 'passrewards: default config, paged, opens at the page of the next tier',
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 2600);
    },
    test: async function () {
      ok(await this.runCommand('passrewards'));
      expect(this.pms()).to.deep.equal([
        'Season 1 rewards, page 2/4 (500 XP per tier). You are tier 5.',
        'Tier 6: free 100 coins | premium 250 coins',
        'Tier 7: free 100 coins | premium 250 coins',
        'Tier 8: free 100 coins | premium 250 coins',
        'Tier 9: free 100 coins | premium 250 coins',
        'Tier 10: free 500 coins | premium 1,000 coins',
        'Next page: /passrewards 3',
      ]);
      ok(await this.runCommand('passrewards', { page: 4 }));
      expect(this.pms()[12]).to.equal('Tier 20: free 1,000 coins | premium 2,500 coins');
      expect(this.pms()).to.have.length(13);
      expect(failed(this, await this.runCommand('passrewards', { page: 9 }))).to.equal('There are only 4 pages. Try /passrewards 4');
    },
  }),

  createModuleTest({
    ...base,
    name: 'passtop: paged leaderboard with the own rank',
    userConfig: SMALL,
    otherPlayers: Array.from({ length: 6 }, (_, i) => ({ name: `P${i + 1}` })),
    setup: function () {
      seedState(this);
      this.otherPlayers.forEach((p, i) => seedXp(this, p.player.id, 1000 - i * 100));
      seedXp(this, this.player.id, 50);
      seedXp(this, this.player.id, 99999, 'old-season');
    },
    test: async function () {
      ok(await this.runCommand('passtop'));
      expect(this.pms()).to.deep.equal([
        'Top of Season 1, page 1/2:',
        '1. P1 - tier 5 (1,000 XP)',
        '2. P2 - tier 5 (900 XP)',
        '3. P3 - tier 5 (800 XP)',
        '4. P4 - tier 5 (700 XP)',
        '5. P5 - tier 5 (600 XP)',
        'Your rank: 7 of 7 (tier 0, 50 XP).',
      ]);
      ok(await this.runCommand('passtop', { page: 2 }));
      expect(this.pms().slice(7)).to.deep.equal(['Top of Season 1, page 2/2:', '6. P6 - tier 5 (500 XP)', `7. ${this.player.name} - tier 0 (50 XP)`]);
      expect(failed(this, await this.runCommand('passtop', { page: 3 }))).to.equal('There are only 2 pages. Try /passtop 2');
    },
  }),

  // ---------------- admin XP ----------------
  createModuleTest({
    ...base,
    name: 'passxp: gives XP without limit or multiplier, removes never below 0, refuses bad numbers',
    userConfig: { ...SMALL, dailyXpCap: 10 },
    otherPlayers: [{ name: 'Bob' }],
    setup: function () {
      seedState(this);
    },
    test: async function () {
      const bob = this.otherPlayers[0]!;
      const target = bob.pog;
      ok(await this.runCommand('passxp', { player: target, amount: 250 }));
      expect(xp(this, bob.player.id)).to.equal(250);
      expect(this.pms()).to.deep.equal(['Gave 250 XP to Bob. Now: 250 XP, tier 2.']);
      expect(this.client.pmsTo(bob.pog.gameId)).to.deep.equal([
        'You reached tier 2 of Season 1! Type /passclaim to get your reward.',
        'An admin gave you 250 season XP. You now have 250 XP, tier 2.',
      ]);
      ok(await this.runCommand('passxp', { player: target, amount: -1000 }));
      expect(xp(this, bob.player.id)).to.equal(0);
      expect(this.pms()[1]).to.equal('Removed 250 XP from Bob. Now: 0 XP, tier 0.');
      ok(await this.runCommand('passxp', { player: target, amount: -5 }));
      expect(this.pms()[2]).to.equal('Bob has no season XP to remove.');
      for (const amount of [0, 1.5, 'abc', '', Number.NaN, null]) {
        expect(failed(this, await this.runCommand('passxp', { player: target, amount: amount as any }))).to.match(/^The amount must be a whole number, not 0/);
      }
      expect(failed(this, await this.runCommand('passxp', { player: target, amount: 1000001 }))).to.equal('The amount can be at most 1,000,000 XP at a time.');
      expect(failed(this, await this.runCommand('passxp', { amount: 5 }))).to.match(/^Name the player/);
      expect(xp(this, bob.player.id)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'passxp: two removals at the same moment never leave a negative total; no season = refused',
    userConfig: SMALL,
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 100);
    },
    test: async function () {
      const target = this.pog;
      const both = await Promise.all([
        this.runCommand('passxp', { player: target, amount: -80 }),
        this.runCommand('passxp', { player: target, amount: -80 }),
      ]);
      for (const r of both) ok(r);
      expect(xp(this, this.player.id)).to.equal(0);
      ok(await this.runCommand('seasonend'));
      expect(failed(this, await this.runCommand('passxp', { player: target, amount: 5 }))).to.equal('No season is running. Start one first: /seasonstart');
    },
  }),

  createModuleTest({
    ...base,
    name: 'a broken season row counts as "no season" and never crashes a hook',
    userConfig: SMALL,
    setup: function () {
      seedRow(this, 'sp_season', '{not json');
    },
    test: async function () {
      ok(await kill(this));
      ok(await this.runCommand('pass'));
      expect(this.pms()[0]).to.match(/^No season is running/);
      ok(await this.runCommand('seasonstart'));
      expect(state(this).current.name).to.equal('Season 1');
    },
  }),
];

describe('season-pass', () => {
  for (const t of tests) t.run();
});
