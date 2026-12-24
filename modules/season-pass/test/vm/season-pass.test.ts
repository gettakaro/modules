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

type Season = { id: string; n: number; name: string; startMs: number; endMs: number; endedMs?: number; graceDays?: number; rules?: unknown };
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
  // `previous` (one ended season) is the shape version 1.0.0 wrote first: it must keep loading.
  const value = { current: season(), stopped: false, count: 1, token: 'seed', ...state };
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

const state = (t: ModuleTest) => {
  const s = JSON.parse(t.variables.all.find((r) => r.key === 'sp_season')!.value);
  return { ...s, previous: s.ended?.at(-1) ?? null };
};
/** The leaderboard row, built from the season's XP rows (what granting that XP would have written). */
function seedBoard(t: ModuleTest, sid = SID, startMs = NOW_MS - 5 * DAY) {
  const rows = t.variables.all
    .filter((r) => r.key === `sp_xp:${sid}`)
    .map((r) => [r.playerId, Number(r.value)] as [string, number])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25);
  t.variables.insert({ key: 'sp_top', value: JSON.stringify({ sid, start: startMs, rows }), ...scope(t) });
}
const board = (t: ModuleTest) => JSON.parse(t.variables.all.find((r) => r.key === 'sp_top')?.value ?? '{"rows":[]}');
/** The copy of the tiers and rewards a season takes when it starts (SMALL). */
const RULES = { x: 100, n: 5, f: 10, p: 25, c: [[5, 100, [], 300, []]] };
const is7d2d = (t: ModuleTest) =>
  t.client.stubs.gameserver.gameServerControllerGetOne!.callsFake(async (id: string) => ({
    data: { data: { id, name: 'Test server', type: 'GENERIC', game: '7d2d', connectorName: 'takaro-7d2d' } },
  }) as any);
const setClock = (t: ModuleTest, ms: number) => {
  (t as any).contextOverride.Date.now = () => ms;
};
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
      seedBoard(this);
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
      seedBoard(this);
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
      // The rollover reads the small board, not every XP row: the tick keeps its time for playtime XP.
      expect(this.client.stubs.variable.variableControllerSearch!.callCount).to.be.at.most(4);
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
      seedBoard(this);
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
      is7d2d(this);
    },
    test: async function () {
      const killer = this.otherPlayers[0]!;
      const log = (msg: string) => this.runHook('on-kill-log', { eventData: { msg }, withPlayer: false });
      ok(await log(`Chat (from 'Steam_1', entity id '171', to 'Global'): 'Killer': ${KILL_LINE}`));
      ok(await log(`2026-12-10T12:00:00 123.4 INF Chat handled by mod 'CSMM Patrons': Chat (from 'Steam_1', entity id '171', to 'Global'): 'Killer': ${KILL_LINE}`));
      ok(await log(`something before ${KILL_LINE}`));
      // Not a real timestamp in front: any two words used to pass.
      ok(await log(`fake line INF ${KILL_LINE}`));
      // A console command echo carries text a player chose.
      ok(await log(`2026-12-10T12:00:00 123.4 INF Executing command 'say "${KILL_LINE}"' by Telnet`));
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
      is7d2d(this);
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
      // A claim that meets another one on the counter steps back: what is paid always matches the counters.
      expect(balance(this)).to.equal(claimed(this, this.player.id, 'f') * 10 + claimed(this, this.player.id, 'p') * 25);
      expect(balance(this)).to.be.at.least(10);
      // Whatever the race left open is paid by the next command, once.
      await this.runCommand('passclaim');
      expect(balance(this)).to.equal(3 * 10 + 3 * 25);
      expect(addCurrency(this).callCount).to.equal(6);
      expect(claimed(this, this.player.id, 'f')).to.equal(3);
      expect(claimed(this, this.player.id, 'p')).to.equal(3);
      await this.runCommand('passclaim');
      expect(addCurrency(this).callCount).to.equal(6);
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
      // One counter call for the whole jump to tier 3, none for the track without any reward.
      const calls = this.client.stubs.variable.variableControllerIncrement!.getCalls().map((c) => c.args[0] as any);
      expect(calls.filter((c) => c.key === `sp_claimed:${SID}:f`).map((c) => c.amount)).to.deep.equal([3]);
      expect(calls.filter((c) => c.key === `sp_claimed:${SID}:p`)).to.have.length(0);
      expect(claimed(this, this.player.id, 'f')).to.equal(3);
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
      // A saved reward waits 30 days at most: it can never fill the variable quota for good.
      expect(rowsLike(this, 'sp_pending:')[0]!.expiresAt).to.equal(new Date(NOW_MS + 30 * DAY).toISOString());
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
    name: 'economy off: tiers are still claimed and items given; the currency adds up in ONE row per track and is paid once the economy is on',
    settings: ECONOMY_OFF,
    // Tier 1 = items + 10 coins, tier 2 = 10 coins (default), tier 3 = items only.
    userConfig: {
      ...SMALL,
      tiers: [
        { tier: 1, freeCurrency: 10, freeItems: [{ item: 'minecraft:diamond', amount: 2 }], premiumCurrency: 0 },
        { tier: 3, freeCurrency: 0, freeItems: [{ item: 'minecraft:emerald', amount: 1 }], premiumCurrency: 0 },
      ],
    },
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 300);
      itemNames(this);
    },
    test: async function () {
      // Kept as long as the season's rows: season end (25d) + claim window (7d) + 2d.
      const saved = '20 coins are saved for you: the economy is off on this server. Type /passclaim once it is on again (kept for 34d).';
      ok(await this.runCommand('passclaim'));
      // Nothing is stuck behind the currency tier: all three tiers are claimed, both item rewards given.
      expect(this.pms()).to.deep.equal(['Claimed 3 rewards (tiers 1-3): 2x diamond, 1x emerald.', saved]);
      expect(claimed(this, this.player.id, 'f')).to.equal(3);
      expect(giveItem(this).callCount).to.equal(2);
      // One row for the track, holding the sum; no row per tier.
      const owed = rowsLike(this, 'sp_owed:');
      expect(owed.map((r) => [r.key, r.value, r.expiresAt])).to.deep.equal([[`sp_owed:${SID}:f`, '20', new Date(NOW_MS + 34 * DAY).toISOString()]]);
      expect(pending(this)).to.deep.equal([]);
      // Still off: the amount waits, nothing is paid, however often the player tries.
      ok(await this.runCommand('passclaim'));
      ok(await this.runCommand('passclaim'));
      expect(this.pms().slice(2)).to.deep.equal([saved, saved]);
      expect(addCurrency(this).callCount).to.equal(0);
      expect(rowsLike(this, 'sp_owed:')).to.have.length(1);
      ok(await this.runCommand('pass'));
      expect(this.pms()[6]).to.equal('Rewards to claim: 1. Type /passclaim');
      this.client.stubs.settings.settingsControllerGetOne!.callsFake(async (key: string) => ({
        data: { data: { key, value: (ECONOMY_ON as Record<string, string>)[key] } },
      }) as any);
      // Economy on: two commands at once pay the saved amount exactly once.
      await Promise.all([this.runCommand('passclaim'), this.runCommand('passclaim')]);
      expect(this.pms()).to.include('Saved rewards delivered: 20 coins.');
      expect(balance(this)).to.equal(20);
      expect(addCurrency(this).callCount).to.equal(1);
      expect(failed(this, await this.runCommand('passclaim'))).to.match(/^Nothing to claim/);
      expect(balance(this)).to.equal(20);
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
      seedBoard(this);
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
        'Your rank: 7 (tier 0, 50 XP).',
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
  // ---------------- review fixes ----------------
  createModuleTest({
    ...base,
    name: 'time budget: no new claim starts after 15 s; what was claimed is paid, the rest waits for the next passclaim',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 500);
      const store = this.variables;
      let claims = 0;
      this.client.stubs.variable.variableControllerIncrement!.callsFake(async (input: any) => {
        // The second claim is slow: the run is 16 s old when its counter call comes back.
        if (input.key.startsWith('sp_claimed:') && ++claims === 2) setClock(this, NOW_MS + 16000);
        return { data: { data: { ...store.increment(input, NOW) } } } as any;
      });
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal(['Claimed 2 rewards (tiers 1-2): 20 coins.', '3 more rewards to claim: type /passclaim again.']);
      // Tier 2 was claimed before the time ran out, so it is paid; tier 3 was never claimed.
      expect(claimed(this, this.player.id, 'f')).to.equal(2);
      expect(balance(this)).to.equal(20);
      setClock(this, NOW_MS);
      ok(await this.runCommand('passclaim'));
      expect(this.pms()[2]).to.equal('Claimed 3 rewards (tiers 3-5): 120 coins.');
      expect(balance(this)).to.equal(140);
    },
  }),

  createModuleTest({
    ...base,
    name: 'saved reward: paid before its row is removed; a row left "paying" by a cut-off run is reported, never paid again',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      this.variables.insert({
        key: 'sp_pending:1',
        value: JSON.stringify({ currency: 10, tries: 0, why: 'Season 1 tier 1 free' }),
        playerId: this.player.id,
        expiresAt: new Date(NOW_MS + 20 * DAY).toISOString(),
        ...scope(this),
      });
      // The run "dies" after paying: the row cannot be removed.
      this.client.stubs.variable.variableControllerDelete!.callsFake(async (id: string) => {
        const row = this.variables.all.find((r) => r.id === id);
        if (row?.key.startsWith('sp_pending:')) throw timeout();
        this.variables.delete(id, NOW);
        return { data: {} } as any;
      });
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal(['Saved rewards delivered: 10 coins.']);
      expect(balance(this)).to.equal(10);
      const row = rowsLike(this, 'sp_pending:')[0]!;
      expect(JSON.parse(row.value).state).to.equal('paying');
      expect(row.expiresAt).to.equal(new Date(NOW_MS + 20 * DAY).toISOString());
      // The marked row is never delivered a second time: the player is sent to an admin, the log names the row.
      const again = await this.runCommand('passclaim');
      ok(again);
      expect(this.pms()[1]).to.equal('Some rewards may not have arrived. Please ask an admin.');
      expect(JSON.stringify(again.logs)).to.include('UNPAID? saved reward sp_pending:1');
      expect(balance(this)).to.equal(10);
      expect(addCurrency(this).callCount).to.equal(1);
    },
  }),

  createModuleTest({
    ...base,
    name: 'saved reward: no clear answer when taking it = not delivered now, reported, still there',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      seedRow(this, 'sp_pending:1', JSON.stringify({ currency: 10, tries: 0, why: 'Season 1 tier 1 free' }), this.player.id);
      this.client.stubs.variable.variableControllerUpdate!.onFirstCall().rejects(timeout());
    },
    test: async function () {
      const r = await this.runCommand('passclaim');
      ok(r);
      expect(this.pms()).to.deep.equal(['Some rewards may not have arrived. Please ask an admin.']);
      expect(JSON.stringify(r.logs)).to.include('UNPAID? saved reward sp_pending:1');
      expect(addCurrency(this).callCount).to.equal(0);
      expect(pending(this)).to.deep.equal([{ currency: 10, tries: 0, why: 'Season 1 tier 1 free' }]);
    },
  }),

  createModuleTest({
    ...base,
    name: 'saved reward: retried however often it failed before (no drop after 10 tries), its 30-day expiry stays',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      this.variables.insert({
        key: 'sp_pending:1',
        value: JSON.stringify({ currency: 10, tries: 50, why: 'Season 1 tier 1 free' }),
        playerId: this.player.id,
        expiresAt: new Date(NOW_MS + 3 * DAY).toISOString(),
        ...scope(this),
      });
      addCurrency(this).onFirstCall().rejects(refused());
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal(['1 reward could not be delivered now and is saved for you. Type /passclaim again later.']);
      expect(pending(this)).to.deep.equal([{ currency: 10, tries: 51, why: 'Season 1 tier 1 free' }]);
      expect(rowsLike(this, 'sp_pending:')[0]!.expiresAt).to.equal(new Date(NOW_MS + 3 * DAY).toISOString());
      ok(await this.runCommand('passclaim'));
      expect(this.pms()[1]).to.equal('Saved rewards delivered: 10 coins.');
      expect(balance(this)).to.equal(10);
      expect(pending(this)).to.deep.equal([]);
      expect(this.variables.versionlessUpdates).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'saved rewards: at most 10 per command, the rest with the next command',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      for (let i = 0; i < 12; i++) seedRow(this, `sp_pending:${i}`, JSON.stringify({ currency: 1, tries: 0, why: 'test' }), this.player.id);
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal(['Saved rewards delivered: 10 coins.', '2 more rewards to claim: type /passclaim again.']);
      expect(pending(this)).to.have.length(2);
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(12);
      expect(pending(this)).to.have.length(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'claim window: fixed when the season starts; changing the setting later neither reopens nor closes it',
    // Live setting: 30 days. Each season keeps the number it started with.
    userConfig: { ...SMALL, claimGraceDays: 30, mobKillXp: 20 },
    permissions: [],
    setup: function () {
      seedState(this, {
        current: season({ id: '3-c', n: 3, name: 'Season 3', graceDays: 0 }),
        ended: [
          // Started with 1 day, ended 2 days ago: closed, whatever the setting says now.
          season({ id: '1-a', name: 'Season 1', endMs: NOW_MS - 2 * DAY, endedMs: NOW_MS - 2 * DAY, graceDays: 1 }),
          // Started with 7 days, ended 6 days ago: open.
          season({ id: '2-b', n: 2, name: 'Season 2', endMs: NOW_MS - 6 * DAY, endedMs: NOW_MS - 6 * DAY, graceDays: 7 }),
        ],
        count: 3,
      });
      seedXp(this, this.player.id, 500, '1-a');
      seedXp(this, this.player.id, 100, '2-b');
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal(['Claimed 1 reward (tier 1): 10 coins.']);
      expect(claimed(this, this.player.id, 'f', '1-a')).to.equal(0);
      // Rows live until 2 days after the season's own window: the same number, the same end time.
      const row = rowsLike(this, 'sp_claimed:2-b:f')[0]!;
      expect(row.expiresAt).to.equal(new Date(NOW_MS - 6 * DAY + 9 * DAY).toISOString());
      ok(await kill(this));
      expect(rowsLike(this, 'sp_xp:3-c')[0]!.expiresAt).to.equal(new Date(NOW_MS + 25 * DAY + 2 * DAY).toISOString());
    },
  }),

  createModuleTest({
    ...base,
    name: 'claim window: a season ended early counts from the day it ended, and seasonstart stores window + rewards',
    userConfig: { ...SMALL, claimGraceDays: 3 },
    permissions: [{ permission: 'SEASON_PASS_MANAGE' }],
    setup: function () {
      // Planned to end in 25 days, ended by hand 4 days ago with a 3-day window: closed.
      seedState(this, { current: null, stopped: true, ended: [season({ endedMs: NOW_MS - 4 * DAY, graceDays: 3 })] });
      seedXp(this, this.player.id, 500);
    },
    test: async function () {
      expect(failed(this, await this.runCommand('passclaim'))).to.equal('No season is running right now, so there is nothing to claim.');
      ok(await this.runCommand('seasonstart'));
      const s = state(this);
      expect(s.current.graceDays).to.equal(3);
      expect(s.current.rules).to.deep.equal(RULES);
    },
  }),

  createModuleTest({
    ...base,
    name: 'an ended season pays by the tiers and rewards it started with, not by today\'s settings',
    // Season 1 ran with 100 XP per tier and 10 coins. Today: 10 XP per tier, 1,000 coins, 50 tiers.
    userConfig: { ...SMALL, xpPerTier: 10, tierCount: 50, freeCurrency: 1000, tiers: [] },
    permissions: [{ permission: 'SEASON_PASS_MANAGE' }],
    setup: function () {
      seedState(this, {
        current: season({ id: '2-b', n: 2, name: 'Season 2', rules: RULES, graceDays: 7 }),
        ended: [season({ endMs: NOW_MS - DAY, endedMs: NOW_MS - DAY, rules: RULES, graceDays: 7 })],
        count: 2,
      });
      seedXp(this, this.player.id, 250);
      seedClaimed(this, this.player.id, 1, 'f');
      seedXp(this, this.player.id, 120, '2-b');
    },
    test: async function () {
      ok(await this.runCommand('pass'));
      // The running season also keeps its own rules until it ends.
      expect(this.pms()[0]).to.equal('Season 2: tier 1/5, 120 XP. 80 XP to tier 2. Ends in 25d.');
      expect(this.pms()[2]).to.equal('Rewards to claim: 2. Type /passclaim');
      ok(await this.runCommand('passclaim'));
      // Season 1: tier 2 only (250 XP = tier 2 then, not tier 25 now), 10 coins. Season 2: tier 1, 10 coins.
      expect(this.pms()[3]).to.equal('Claimed 2 rewards (tiers 1-2): 20 coins.');
      expect(balance(this)).to.equal(20);
      expect(claimed(this, this.player.id, 'f')).to.equal(2);
      expect(claimed(this, this.player.id, 'f', '2-b')).to.equal(1);
      ok(await this.runCommand('passrewards'));
      expect(this.pms()[4]).to.match(/^Season 2 rewards, page 1\/1/);
      // The next season takes today's settings.
      ok(await this.runCommand('seasonend'));
      ok(await this.runCommand('seasonstart'));
      expect(state(this).current.rules).to.deep.equal({ x: 10, n: 50, f: 1000, p: 25, c: [] });
    },
  }),

  createModuleTest({
    ...base,
    name: 'several ended seasons keep their claim windows: all are claimed oldest first, ending another season drops only closed ones',
    userConfig: SMALL,
    permissions: [{ permission: 'SEASON_PASS_MANAGE' }],
    setup: function () {
      const ended = (id: string, n: number, daysAgo: number) =>
        season({ id, n, name: `Season ${n}`, endMs: NOW_MS - daysAgo * DAY, endedMs: NOW_MS - daysAgo * DAY, graceDays: 7, rules: RULES });
      seedState(this, {
        current: season({ id: '4-d', n: 4, name: 'Season 4', graceDays: 7, rules: RULES }),
        ended: [ended('1-a', 1, 20), ended('2-b', 2, 3), ended('3-c', 3, 1)],
        count: 4,
      });
      seedXp(this, this.player.id, 500, '1-a');
      seedXp(this, this.player.id, 100, '2-b');
      seedXp(this, this.player.id, 200, '3-c');
      seedXp(this, this.player.id, 100, '4-d');
    },
    test: async function () {
      ok(await this.runCommand('pass'));
      expect(this.pms()[2]).to.equal('Rewards to claim: 4. Type /passclaim');
      ok(await this.runCommand('passclaim'));
      expect(this.pms()[3]).to.equal('Claimed 4 rewards (tiers 1-2): 40 coins.');
      const keys = this.client.stubs.variable.variableControllerIncrement!.getCalls()
        .map((c) => (c.args[0] as any).key as string)
        .filter((k) => k.startsWith('sp_claimed:'));
      expect(keys).to.deep.equal(['sp_claimed:2-b:f', 'sp_claimed:3-c:f', 'sp_claimed:3-c:f', 'sp_claimed:4-d:f']);
      expect(claimed(this, this.player.id, 'f', '1-a')).to.equal(0);
      // Ending season 4 (by hand, early) keeps the windows of seasons 2 and 3; the closed season 1 goes.
      ok(await this.runCommand('seasonend'));
      expect(state(this).ended.map((s: Season) => s.id)).to.deep.equal(['2-b', '3-c', '4-d']);
    },
  }),

  createModuleTest({
    ...base,
    name: 'leaderboard: XP keeps a small top row up to date; a failed board write never loses XP',
    userConfig: { ...SMALL, mobKillXp: 4 },
    setup: function () {
      seedState(this);
    },
    test: async function () {
      ok(await kill(this));
      expect(board(this)).to.deep.equal({ sid: SID, start: NOW_MS - 5 * DAY, rows: [[this.player.id, 4]] });
      // A small gain is not worth a write: the board may be a little behind...
      ok(await kill(this));
      expect(board(this).rows).to.deep.equal([[this.player.id, 4]]);
      // ...passtop still shows the exact XP.
      ok(await this.runCommand('passtop'));
      expect(this.pms()[1]).to.equal(`1. ${this.player.name} - tier 0 (8 XP)`);
      ok(await kill(this));
      ok(await kill(this));
      expect(board(this).rows).to.deep.equal([[this.player.id, 16]]);
      // The board cannot be written: the hook still succeeds and the XP is stored.
      this.client.stubs.variable.variableControllerUpdate!.rejects(new Error('Request failed with status code 500'));
      for (let i = 0; i < 4; i++) ok(await kill(this));
      expect(xp(this, this.player.id)).to.equal(32);
      expect(board(this).rows).to.deep.equal([[this.player.id, 16]]);
    },
  }),

  createModuleTest({
    ...base,
    name: 'leaderboard: two hooks writing the board at the same moment both land (version check + one retry)',
    userConfig: { ...SMALL, mobKillXp: 50 },
    setup: function () {
      seedState(this);
    },
    test: async function () {
      // Both runs read "no board yet"; the second create is refused (409), reads again and updates.
      for (const r of await Promise.all([kill(this), kill(this), kill(this)])) ok(r);
      expect(xp(this, this.player.id)).to.equal(150);
      expect(rowsLike(this, 'sp_top')).to.have.length(1);
      expect((board(this).rows as [string, number][]).map((r) => r[0])).to.deep.equal([this.player.id]);
      expect(this.variables.versionlessUpdates).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'passtop with many players: top 25 from the board in a few searches, own numbers for everyone else',
    userConfig: SMALL,
    otherPlayers: Array.from({ length: 30 }, (_, i) => ({ name: `P${i + 1}` })),
    setup: function () {
      seedState(this);
      this.otherPlayers.forEach((p, i) => seedXp(this, p.player.id, 3000 - i * 100));
      seedXp(this, this.player.id, 150);
      seedBoard(this);
    },
    test: async function () {
      ok(await this.runCommand('passtop', { page: 5 }));
      expect(this.pms()).to.deep.equal([
        'Top of Season 1, page 5/5:',
        '21. P21 - tier 5 (1,000 XP)',
        '22. P22 - tier 5 (900 XP)',
        '23. P23 - tier 5 (800 XP)',
        '24. P24 - tier 5 (700 XP)',
        '25. P25 - tier 5 (600 XP)',
        'You: tier 1 (150 XP), not in the top 25 yet.',
      ]);
      // Season + board, the 25 exact totals, the player's own rows: never one page per 100 players.
      expect(this.client.stubs.variable.variableControllerSearch!.callCount).to.equal(3);
      expect(failed(this, await this.runCommand('passtop', { page: 6 }))).to.equal('There are only 5 pages. Try /passtop 5');
    },
  }),

  createModuleTest({
    ...base,
    name: 'PvP log on another game: the default (7 Days to Die) pattern does not run',
    userConfig: { ...SMALL, pvpKillXp: 25 },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    setup: function () {
      seedState(this);
    },
    test: async function () {
      // The test server is not 7 Days to Die: there a log line of this shape could be player text.
      const r = await this.runHook('on-kill-log', { eventData: { msg: KILL_LINE }, withPlayer: false });
      ok(r);
      expect(JSON.stringify(r.logs)).to.include('only runs on 7 Days to Die');
      ok(await this.runHook('on-kill-log', { eventData: { msg: `2026-12-10T12:00:00 123.4 INF ${KILL_LINE}` }, withPlayer: false }));
      expect(xp(this, this.otherPlayers[0]!.player.id)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'PvP log on another game: a pattern set by the admin runs; chat lines and command echoes never count',
    userConfig: { ...SMALL, pvpKillXp: 25, killLogPattern: '(?<victim>\\w+) was killed by (?<killer>\\w+)' },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    setup: function () {
      seedState(this);
    },
    test: async function () {
      const killer = this.otherPlayers[0]!;
      const log = (msg: string) => this.runHook('on-kill-log', { eventData: { msg }, withPlayer: false });
      ok(await log("Chat (from 'Steam_1', entity id '171', to 'Global'): 'Killer': Victim was killed by Killer"));
      ok(await log("Executing command 'say Victim was killed by Killer' by Telnet from 10.0.0.1"));
      expect(xp(this, killer.player.id)).to.equal(0);
      ok(await log('[PVP] Victim was killed by Killer'));
      expect(xp(this, killer.player.id)).to.equal(25);
      expect(this.client.stubs.gameserver.gameServerControllerGetOne!.callCount).to.equal(0);
    },
  }),
  createModuleTest({
    ...base,
    name: 'a very big reward table goes into its own row per season and still prices that season after the settings change',
    userConfig: {
      ...SMALL,
      tierCount: 100,
      tiers: Array.from({ length: 100 }, (_, i) => ({
        tier: i + 1,
        freeCurrency: 7,
        premiumCurrency: 0,
        freeItems: Array.from({ length: 6 }, (_, j) => ({ item: `some_mod:a_rather_long_item_name_${i}_${j}`, amount: 1 })),
      })),
    },
    permissions: [{ permission: 'SEASON_PASS_MANAGE' }],
    setup: function () {
      seedState(this, { current: null, stopped: true, count: 0 });
      giveItem(this).rejects(refused());
    },
    test: async function () {
      ok(await this.runCommand('seasonstart'));
      const s = state(this);
      expect(s.current.rulesRow).to.equal(true);
      expect(s.current.rules).to.equal(undefined);
      const row = rowsLike(this, `sp_rules:${s.current.id}`)[0]!;
      expect(row.value.length).to.be.above(20000);
      expect(row.expiresAt).to.equal(new Date(s.current.endMs + 9 * DAY).toISOString());
      seedXp(this, this.player.id, 300, s.current.id);
      ok(await this.runCommand('seasonend'));
      expect(state(this).ended[0].rules).to.equal(undefined);
      // Its rules row is gone: the season pays nothing rather than by today's settings.
      this.variables.delete(row.id, NOW);
      expect(failed(this, await this.runCommand('passclaim'))).to.equal('No season is running right now, so there is nothing to claim.');
      expect(balance(this)).to.equal(0);
      // With its row: tiers 1-3 at 7 coins each, as stored when the season started.
      this.variables.insert({ key: row.key, value: row.value, ...scope(this) });
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(21);
    },
  }),

  createModuleTest({
    ...base,
    name: 'slow item gives: after 22 s the rest of a claimed tier is saved, not dropped at the cut-off',
    userConfig: {
      ...SMALL,
      tiers: [{ tier: 1, freeCurrency: 0, premiumCurrency: 0, freeItems: [{ item: 'a', amount: 1 }, { item: 'b', amount: 2 }, { item: 'c', amount: 3 }] }],
    },
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 100);
      itemNames(this);
      giveItem(this).callsFake(async () => {
        setClock(this, NOW_MS + 23000);
        return { data: {} } as any;
      });
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(giveItem(this).callCount).to.equal(1);
      expect(this.pms()).to.deep.equal([
        'Claimed 1 reward (tier 1): 1x a.',
        '1 reward could not be delivered now and is saved for you. Type /passclaim again later.',
      ]);
      expect(pending(this)[0].items).to.deep.equal([{ item: 'b', amount: 2, quality: '' }, { item: 'c', amount: 3, quality: '' }]);
    },
  }),

  createModuleTest({
    ...base,
    name: 'saved reward: a refused "take" (not a conflict) is told to the player; a row left "paying" is not counted as claimable',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      seedRow(this, 'sp_pending:1', JSON.stringify({ currency: 10, tries: 0, why: 'x' }), this.player.id);
      seedRow(this, 'sp_pending:2', JSON.stringify({ currency: 10, tries: 0, why: 'x', state: 'paying', at: 1 }), this.player.id);
      this.client.stubs.variable.variableControllerUpdate!.onFirstCall().rejects(refused());
    },
    test: async function () {
      ok(await this.runCommand('pass'));
      expect(this.pms()[2]).to.equal('Rewards to claim: 1. Type /passclaim');
      ok(await this.runCommand('passclaim'));
      expect(this.pms().slice(3)).to.deep.equal([
        'Claiming did not work right now. Nothing was lost: try again in a moment.',
        'Some rewards may not have arrived. Please ask an admin.',
      ]);
      expect(balance(this)).to.equal(0);
      expect(pending(this)).to.have.length(2);
    },
  }),
  createModuleTest({
    ...base,
    name: 'economy on again but the payment is refused: the amount becomes a normal saved reward (same expiry) and is paid later',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      this.variables.insert({ key: `sp_owed:${SID}:f`, value: '30', playerId: this.player.id, expiresAt: new Date(NOW_MS + 9 * DAY).toISOString(), ...scope(this) });
      addCurrency(this).onFirstCall().rejects(refused());
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal(['1 reward could not be delivered now and is saved for you. Type /passclaim again later.']);
      expect(rowsLike(this, 'sp_owed:')[0]!.value).to.equal('0');
      expect(pending(this)).to.deep.equal([{ currency: 30, tries: 1, why: `saved currency sp_owed:${SID}:f` }]);
      expect(rowsLike(this, 'sp_pending:')[0]!.expiresAt).to.equal(new Date(NOW_MS + 9 * DAY).toISOString());
      ok(await this.runCommand('passclaim'));
      expect(balance(this)).to.equal(30);
      expect(pending(this)).to.deep.equal([]);
      expect(this.variables.versionlessUpdates).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'claim window is capped at 5 season lengths when the season starts, and the end message shows the real days',
    userConfig: { ...SMALL, claimGraceDays: 7 },
    permissions: [{ permission: 'SEASON_PASS_MANAGE' }],
    setup: function () {
      seedState(this, { current: null, stopped: true, count: 0 });
    },
    test: async function () {
      ok(await this.runCommand('seasonstart', { days: 1 }));
      expect(state(this).current.graceDays).to.equal(5);
      ok(await this.runCommand('seasonend'));
      expect(broadcasts(this)).to.include('Unclaimed rewards of Season 1 can be claimed with /passclaim for 5 more days.');
      // A season of 2 days or more keeps the full 7 days.
      ok(await this.runCommand('seasonstart', { days: 2 }));
      expect(state(this).current.graceDays).to.equal(7);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a 7th ended season inside its window: the admin who ends/starts seasons by hand is told which window closed early',
    userConfig: SMALL,
    permissions: [{ permission: 'SEASON_PASS_MANAGE' }],
    setup: function () {
      seedState(this, {
        current: season({ id: '7-g', n: 7, name: 'Season 7', graceDays: 7 }),
        ended: Array.from({ length: 6 }, (_, i) =>
          season({ id: `${i + 1}-x`, n: i + 1, name: `Season ${i + 1}`, endMs: NOW_MS - DAY, endedMs: NOW_MS - (6 - i) * 3600000, graceDays: 7 }),
        ),
        count: 7,
      });
    },
    test: async function () {
      const r = await this.runCommand('seasonend');
      ok(r);
      expect(this.pms()).to.deep.equal([
        'Season 7 ended. Start the next season with /seasonstart',
        'Note: the claim window of Season 1 was closed early. Only 6 ended seasons can be open for claims at once.',
      ]);
      // The players are told too, not only the admin.
      expect(broadcasts(this)).to.include('Note: the claim window of Season 1 was closed early. Only 6 ended seasons can be open for claims at once.');
      expect(state(this).ended.map((s: Season) => s.n)).to.deep.equal([2, 3, 4, 5, 6, 7]);
      expect(JSON.stringify(r.logs)).to.include('closing the oldest early: Season 1');
    },
  }),
  createModuleTest({
    ...base,
    name: 'saved currency being paid when the run stops: the amount sits in a "paying" row, is reported and never paid twice',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      this.variables.insert({ key: `sp_owed:${SID}:f`, value: '30', playerId: this.player.id, expiresAt: new Date(NOW_MS + 9 * DAY).toISOString(), ...scope(this) });
      // No answer from the payment: for the module this is the same as being cut off right after it.
      addCurrency(this).onFirstCall().rejects(timeout());
    },
    test: async function () {
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal(['Some rewards may not have arrived. Please ask an admin.']);
      expect(rowsLike(this, 'sp_owed:')[0]!.value).to.equal('0');
      const row = rowsLike(this, 'sp_pending:')[0]!;
      expect(JSON.parse(row.value)).to.include({ currency: 30, state: 'paying' });
      expect(row.expiresAt).to.equal(new Date(NOW_MS + 9 * DAY).toISOString());
      const again = await this.runCommand('passclaim');
      ok(again);
      expect(JSON.stringify(again.logs)).to.include('UNPAID? saved reward sp_pending:');
      expect(addCurrency(this).callCount).to.equal(1);
    },
  }),

  createModuleTest({
    ...base,
    name: 'saved currency: paid through a marked row that is removed after, with a closing log line; not started late in the run',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      this.variables.insert({ key: `sp_owed:${SID}:f`, value: '30', playerId: this.player.id, expiresAt: new Date(NOW_MS + 9 * DAY).toISOString(), ...scope(this) });
    },
    test: async function () {
      // The run is already 16 s old when it gets to the saved currency: it is left for the next command.
      const settings = (late: boolean) =>
        this.client.stubs.settings.settingsControllerGetOne!.callsFake(async (key: string) => {
          if (late) setClock(this, NOW_MS + 16000);
          return { data: { data: { key, value: (ECONOMY_ON as Record<string, string>)[key] } } } as any;
        });
      settings(true);
      ok(await this.runCommand('passclaim'));
      expect(this.pms()).to.deep.equal(['1 more reward to claim: type /passclaim again.']);
      expect(rowsLike(this, 'sp_owed:')[0]!.value).to.equal('30');
      setClock(this, NOW_MS);
      settings(false);
      // The mark exists while the payment runs.
      let during: unknown[] = [];
      const pay = addCurrency(this);
      const ledger = this.currency;
      pay.callsFake(async (_gs: string, playerId: string, body: any) => {
        during = pending(this);
        (ledger as any).add?.(playerId, body.currency);
        return { data: { data: {} } } as any;
      });
      const r = await this.runCommand('passclaim');
      ok(r);
      expect(during).to.have.length(1);
      expect(during[0]).to.include({ currency: 30, state: 'paying' });
      expect(pending(this)).to.deep.equal([]);
      expect(this.pms()[1]).to.equal('Saved rewards delivered: 30 coins.');
      expect(JSON.stringify(r.logs)).to.include(`paid 30 of sp_owed:${SID}:f`);
    },
  }),

  createModuleTest({
    ...base,
    name: 'saved currency: an unclear put-back is not called "saved"; the negative counter is reported and reset',
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      this.variables.insert({ key: `sp_owed:${SID}:f`, value: '30', playerId: this.player.id, expiresAt: new Date(NOW_MS + 9 * DAY).toISOString(), ...scope(this) });
      const store = this.variables;
      let calls = 0;
      this.client.stubs.variable.variableControllerIncrement!.callsFake(async (input: any) => {
        if (input.key.startsWith('sp_owed:') && ++calls <= 2) {
          // 1st call: another command took the amount at the same moment. 2nd call: the put-back times out.
          if (calls === 2) throw timeout();
          store.increment(input, NOW);
        }
        return { data: { data: { ...store.increment(input, NOW) } } } as any;
      });
    },
    test: async function () {
      const r = await this.runCommand('passclaim');
      ok(r);
      expect(this.pms()).to.deep.equal(['Some rewards may not have arrived. Please ask an admin.']);
      expect(JSON.stringify(r.logs)).to.include(`Check the value of sp_owed:${SID}:f before paying by hand`);
      expect(addCurrency(this).callCount).to.equal(0);
      expect(rowsLike(this, 'sp_owed:')[0]!.value).to.equal('-30');
      // The next claim reports the broken counter and sets it back to 0, so it cannot eat a later amount.
      const next = await this.runCommand('passclaim');
      expect(JSON.stringify(next.logs)).to.include(`sp_owed:${SID}:f of ${this.player.id} is at -30`);
      expect(rowsLike(this, 'sp_owed:')[0]!.value).to.equal('0');
    },
  }),

  createModuleTest({
    ...base,
    name: 'economy off and the currency cannot be saved at all: the tier is handed back, the player is told, nothing is lost',
    settings: ECONOMY_OFF,
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 200);
      const store = this.variables;
      this.client.stubs.variable.variableControllerIncrement!.callsFake(async (input: any) => {
        if (input.key.startsWith('sp_owed:')) throw refused();
        return { data: { data: { ...store.increment(input, NOW) } } } as any;
      });
      this.client.stubs.variable.variableControllerCreate!.rejects(refused());
    },
    test: async function () {
      const r = await this.runCommand('passclaim');
      ok(r);
      expect(this.pms()).to.deep.equal([
        'The economy is off and your coins could not be saved right now, so that tier was not claimed. Nothing is lost: try /passclaim again later.',
      ]);
      expect(claimed(this, this.player.id, 'f')).to.equal(0);
      expect(JSON.stringify(r.logs)).to.include('Season 1 tier 1 free handed back');
    },
  }),

  createModuleTest({
    ...base,
    name: 'economy off, nothing saved and the hand-back fails too: logged as UNPAID with player, season, tier and amount',
    settings: ECONOMY_OFF,
    userConfig: SMALL,
    permissions: [],
    setup: function () {
      seedState(this);
      seedXp(this, this.player.id, 100);
      const store = this.variables;
      this.client.stubs.variable.variableControllerIncrement!.callsFake(async (input: any) => {
        if (input.key.startsWith('sp_owed:') || input.amount < 0) throw refused();
        return { data: { data: { ...store.increment(input, NOW) } } } as any;
      });
      this.client.stubs.variable.variableControllerCreate!.rejects(refused());
    },
    test: async function () {
      const r = await this.runCommand('passclaim');
      ok(r);
      expect(this.pms()).to.include('Some rewards may not have arrived. Please ask an admin.');
      expect(JSON.stringify(r.logs)).to.include(`UNPAID 10 for ${this.player.id}, season Season 1 (${SID}), tier 1 free`);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a season that starts while 6 claim windows are open gets none (players are told) and never pushes an older season out',
    userConfig: SMALL,
    permissions: [{ permission: 'SEASON_PASS_MANAGE' }],
    setup: function () {
      seedState(this, { current: null, stopped: true, ended: Array.from({ length: 6 }, (_, i) =>
          season({ id: `${i + 1}-x`, n: i + 1, name: `Season ${i + 1}`, endMs: NOW_MS - DAY, endedMs: NOW_MS - (6 - i) * 3600000, graceDays: 7 }),
        ), count: 6 });
    },
    test: async function () {
      ok(await this.runCommand('seasonstart'));
      expect(state(this).current.graceDays).to.equal(0);
      expect(broadcasts(this)).to.deep.equal([
        'Season 7 has started! Play to earn XP and climb 5 reward tiers in 30 days. Type /pass',
        'Season 7 has no claim window after it ends: claim your rewards with /passclaim before the season is over.',
      ]);
      expect(this.pms()[1]).to.equal('Note: this season has no claim window, because 6 ended seasons are still open for claims.');
      ok(await this.runCommand('pass'));
      expect(this.pms()).to.include('This season has no claim window: claim with /passclaim before it ends.');
      // Ended right away: all six older windows stay open, nothing is closed early.
      ok(await this.runCommand('seasonend'));
      expect(state(this).ended.map((s: Season) => s.n)).to.deep.equal([1, 2, 3, 4, 5, 6, 7]);
      expect(broadcasts(this).join(' ')).to.not.include('closed early');
      expect(broadcasts(this).join(' ')).to.not.include('Unclaimed rewards of Season 7');
      // With a free slot the next season gets its normal window again.
      setClock(this, NOW_MS + 8 * DAY);
      ok(await this.runCommand('seasonstart'));
      expect(state(this).current.graceDays).to.equal(7);
    },
  }),

  createModuleTest({
    ...base,
    name: 'cron rollover: an auto-started season also gets no window when 6 are open, and a window closed early (old data) is broadcast',
    userConfig: { ...SMALL, autoRestart: true },
    setup: function () {
      seedState(this, { current: season({ id: '7-g', n: 7, name: 'Season 7', endMs: NOW_MS - 1000, graceDays: 7 }), ended: Array.from({ length: 6 }, (_, i) =>
          season({ id: `${i + 1}-x`, n: i + 1, name: `Season ${i + 1}`, endMs: NOW_MS - DAY, endedMs: NOW_MS - (6 - i) * 3600000, graceDays: 7 }),
        ), count: 7 });
    },
    test: async function () {
      ok(await this.runCronJob('tick'));
      const s = state(this);
      expect(s.ended.map((e: Season) => e.n)).to.deep.equal([2, 3, 4, 5, 6, 7]);
      expect(s.current.graceDays).to.equal(0);
      expect(broadcasts(this)).to.include('Note: the claim window of Season 1 was closed early. Only 6 ended seasons can be open for claims at once.');
      expect(broadcasts(this)).to.include('Season 8 has no claim window after it ends: claim your rewards with /passclaim before the season is over.');
    },
  }),
];





describe('season-pass', () => {
  for (const t of tests) t.run();
});
