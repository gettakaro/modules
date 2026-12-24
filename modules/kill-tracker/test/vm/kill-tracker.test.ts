import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { readFileSync } from 'node:fs';
import { createModuleTest, paginated, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const NOW = new Date('2026-12-24T12:00:00.000Z');

type Stats = { kills: number; pvpKills: number; mobKills: number; deaths: number; points: number; currentStreak: number; bestStreak: number; streakV?: number; lastDeathTs?: string };
type Result = { success: boolean; logs: unknown };

const ok = (result: Result) => expect(result.success, JSON.stringify(result.logs)).to.be.true;
const logsOf = (result: Result) => JSON.stringify(result.logs);

let tick = 0;
/** A new event timestamp on every call: two calls are two different events. */
const ts = () => new Date(NOW.getTime() + ++tick * 1000).toISOString();

function statsRow(t: ModuleTest, playerId: string) {
  return t.variables.all.find((r) => r.key === 'kt_stats' && r.playerId === playerId && r.moduleId === t.moduleId);
}

function statsOf(t: ModuleTest, playerId: string): Stats | null {
  const row = statsRow(t, playerId);
  return row ? (JSON.parse(row.value) as Stats) : null;
}

function rowOf(t: ModuleTest, key: string, playerId: string) {
  return t.variables.all.find((r) => r.key === key && r.playerId === playerId && r.moduleId === t.moduleId);
}

function setRow(t: ModuleTest, key: string, playerId: string, value: string) {
  const row = rowOf(t, key, playerId);
  if (row) {
    row.value = value;
    return;
  }
  t.variables.insert({ key, value, gameServerId: t.gameServerId, moduleId: t.moduleId, playerId });
}

/** A stats record as 1.0.0 wrote it: the streak is only in the record, there is no streak counter. */
function seedLegacy(t: ModuleTest, playerId: string, stats: Partial<Stats>) {
  setRow(t, 'kt_stats', playerId, JSON.stringify(stats));
}

/** A 1.1.0 player: stats record plus the atomic streak counter. */
function seedStats(t: ModuleTest, playerId: string, stats: Partial<Stats>) {
  setRow(t, 'kt_stats', playerId, JSON.stringify({ ...stats, streakV: 2 }));
  setRow(t, 'kt_streak', playerId, String(stats.currentStreak ?? 0));
}

const counterOf = (t: ModuleTest, playerId: string) => Number(rowOf(t, 'kt_streak', playerId)?.value ?? 0);
const keysOf = (t: ModuleTest, playerId: string) =>
  t.variables.all.filter((r) => r.playerId === playerId).map((r) => r.key).sort();

/**
 * The variable search of the fake, with a hook: `afterRead(keys)` runs after the answer is built, so a test
 * can let another handler write between a read and the write that follows it.
 */
function interleave(t: ModuleTest, afterRead: (keys: string[]) => void) {
  t.client.stubs.variable.variableControllerSearch!.callsFake(async (query?: unknown) => {
    const f = (query as { filters: Record<string, string[]> }).filters;
    const rows = t.variables.all.filter(
      (r) => f.key!.includes(r.key) && (!f.playerId || f.playerId.includes(r.playerId!)) && f.moduleId!.includes(r.moduleId!),
    );
    const answer = paginated(rows.map((r) => ({ ...r })));
    afterRead(f.key!);
    return answer as never;
  });
}

const broadcasts = (t: ModuleTest) => t.messages.filter((m) => m.recipientGameId === undefined).map((m) => m.message);
const discordCalls = (t: ModuleTest) => t.client.stubs.discord.discordControllerSendMessage!.getCalls().map((c) => c.args);

/** The acting player kills a mob. */
const mobKill = (t: ModuleTest, eventData: Record<string, unknown> = {}) =>
  t.runHook('on-kill', { eventData: { entity: 'zombieArlene', weapon: 'Club', timestamp: ts(), ...eventData } });

/** The 3 second death gate of the acting player has passed (the clock of a test is frozen). */
function deathGatePassed(t: ModuleTest) {
  const gate = rowOf(t, 'kt_dg', t.player.id);
  if (gate) t.variables.delete(gate.id, NOW);
}

/** The acting player dies; `killer` is the attacker when given. Each call is a new death, seconds apart. */
function death(t: ModuleTest, killer?: { pog: { gameId: string }; player: { name: string } }, eventData: Record<string, unknown> = {}) {
  deathGatePassed(t);
  return deathNow(t, killer, eventData);
}

/** Like death(), but at the same moment as the previous death of this player. */
function deathNow(t: ModuleTest, killer?: { pog: { gameId: string }; player: { name: string } }, eventData: Record<string, unknown> = {}) {
  const event: Record<string, unknown> = { player: { gameId: t.pog.gameId, name: t.player.name }, timestamp: ts(), ...eventData };
  if (killer) event.attacker = { gameId: killer.pog.gameId, name: killer.player.name };
  return t.runHook('on-death', { eventData: event });
}

const SHUTDOWN = { shutdownEnabled: true, shutdownMinStreak: 5, shutdownBonusPoints: 25, shutdownBonusPerKill: 10, shutdownBonusMax: 80 };

const tests = [
  // ---------------- 1.0.0 behaviour is unchanged by default ----------------
  createModuleTest({
    name: 'default config: mob kills give points and the every-5 bonus, with the 1.0.0 message and nothing new',
    module: MODULE,
    now: NOW,
    test: async function () {
      for (let i = 0; i < 5; i++) ok(await mobKill(this));

      expect(statsOf(this, this.player.id)).to.deep.equal({ kills: 5, pvpKills: 0, mobKills: 5, deaths: 0, points: 30, currentStreak: 5, bestStreak: 5, streakV: 2 });
      expect(broadcasts(this)).to.deep.equal([`${this.player.name} is on a 5-mob-kill streak! (+25 bonus points)`]);
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
      expect(discordCalls(this)).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'default config: a PvP kill pays the killer, the victim loses points and the streak, no shutdown or named streak',
    module: MODULE,
    now: NOW,
    userConfig: { killBroadcast: true },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      seedStats(this, this.player.id, { kills: 7, pvpKills: 7, mobKills: 0, deaths: 0, points: 70, currentStreak: 7, bestStreak: 7 });
      seedStats(this, killer.player.id, { kills: 2, pvpKills: 2, mobKills: 0, deaths: 0, points: 20, currentStreak: 2, bestStreak: 2 });

      ok(await death(this, killer));

      expect(statsOf(this, this.player.id)).to.include({ deaths: 1, points: 65, currentStreak: 0, bestStreak: 7 });
      expect(statsOf(this, killer.player.id)).to.include({ kills: 3, pvpKills: 3, points: 30, currentStreak: 3 });
      expect(broadcasts(this)).to.deep.equal(['Killer eliminated Victim in PvP! (+10 points)']);
      expect(discordCalls(this)).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'an old kt_stats record without all fields keeps working, and points never go below 0',
    module: MODULE,
    now: NOW,
    userConfig: { deathPenalty: 50 },
    test: async function () {
      seedLegacy(this, this.player.id, { kills: 4, points: 12 });

      ok(await mobKill(this));
      expect(statsOf(this, this.player.id)).to.deep.equal({ kills: 5, pvpKills: 0, mobKills: 1, deaths: 0, points: 13, currentStreak: 1, bestStreak: 1, streakV: 2 });

      ok(await death(this));
      expect(statsOf(this, this.player.id)).to.include({ deaths: 1, points: 0, currentStreak: 0 });
      ok(await this.runCommand('stats'));
      ok(await this.runCommand('killstreaks'));
    },
  }),

  createModuleTest({
    name: 'update from 1.0.0: the streak of an old record carries over to the counter, bonus included, and can be shut down',
    module: MODULE,
    now: NOW,
    userConfig: { ...SHUTDOWN, shutdownMinStreak: 5 },
    player: { name: 'Veteran' },
    otherPlayers: [{ name: 'Killer' }, { name: 'OldTimer' }],
    test: async function () {
      const [killer, oldTimer] = [this.otherPlayers[0]!, this.otherPlayers[1]!];
      const old = { kills: 4, pvpKills: 0, mobKills: 4, deaths: 0, points: 4, currentStreak: 4, bestStreak: 9 };
      seedLegacy(this, this.player.id, old);
      ok(await mobKill(this));
      expect(statsOf(this, this.player.id)).to.deep.equal({ ...old, kills: 5, mobKills: 5, points: 30, currentStreak: 5, streakV: 2 });
      expect(counterOf(this, this.player.id)).to.equal(5);
      expect(broadcasts(this)).to.deep.equal(['Veteran is on a 5-mob-kill streak! (+25 bonus points)']);
      ok(await mobKill(this));
      expect(statsOf(this, this.player.id)!.currentStreak).to.equal(6);

      ok(await death(this, killer));
      expect(statsOf(this, killer.player.id)!.points).to.equal(10 + 80);
      expect(counterOf(this, this.player.id)).to.equal(0);

      // A player who dies before their first 1.1.0 kill: the streak of the old record is the one that ends.
      const counter = rowOf(this, 'kt_streak', this.player.id)!;
      this.variables.delete(counter.id, NOW);
      seedLegacy(this, this.player.id, { ...old, currentStreak: 7 });
      ok(await death(this, oldTimer));
      expect(statsOf(this, oldTimer.player.id)!.points).to.equal(10 + 80);
      expect(statsOf(this, this.player.id)).to.include({ currentStreak: 0, streakV: 2 });
    },
  }),

  createModuleTest({
    name: 'awardCurrency pays points and bonus as currency, the permission count multiplies the base points only',
    module: MODULE,
    now: NOW,
    userConfig: { awardCurrency: true, mobKillPoints: 2, streakBonusInterval: 2, streakBonusPoints: 7 },
    permissions: [{ permission: 'KILL_TRACKER_MULTIPLIER', count: 3 }],
    test: async function () {
      ok(await mobKill(this));
      ok(await mobKill(this));
      expect(statsOf(this, this.player.id)!.points).to.equal(19);
      expect(this.currency.balanceOf(this.player.id)).to.equal(19);
    },
  }),

  // ---------------- no fake kills, no double pay ----------------
  createModuleTest({
    name: 'a kill or death whose log line only quotes one (chat, command echo) is ignored; real lines count',
    module: MODULE,
    now: NOW,
    userConfig: { awardCurrency: true },
    player: { name: 'Faker' },
    otherPlayers: [{ name: 'Friend' }],
    test: async function () {
      const kill = '[CSMM_Patrons]entityKilled: Faker (Steam_76561198000000001) killed zombie Boe with Club';
      const prisma = '[PrismaCore]entityKilled: Faker (Steam_76561198000000001) killed zombie Boe with Club';
      const chat = "Chat (from 'Steam_76561198000000001', entity id '171', to 'Global'): 'Faker': ";
      const fakeKills = [
        `${chat}${kill}`,
        `2026-12-24T12:00:00 1234.567 INF ${chat}${prisma}`,
        `Chat handled by mod 'CSMM Patrons': ${chat}${kill}`,
        `Executing command 'say "${kill}"' by Telnet from 127.0.0.1:5000`,
        `Executing command 'say2 Server ${prisma}' by WebCommandResult_for_say2`,
        `2026-12-24T12:00:00 1234.567 INF Executing command 'pm2 Faker "Entity zombieBoe 171 killed by Faker 123"' from client Steam_76561198000000001`,
        `Denying command 'x' from client Faker ${prisma}`,
      ];
      for (const msg of fakeKills) {
        const result = await mobKill(this, { msg });
        ok(result);
        expect(logsOf(result), msg).to.match(/only quotes a kill/);
      }
      const fakeDeaths = [
        `${chat}GMSG: Player 'Faker' died`,
        `Executing command 'say "GMSG: Player 'Faker' died"' by Telnet from 127.0.0.1:5000`,
        `Executing command 'say [PrismaCore]playerDied: Faker (Steam_76561198000000001) died @ 1 2 3' by Telnet`,
      ];
      for (const msg of fakeDeaths) {
        const result = await death(this, this.otherPlayers[0]!, { msg });
        ok(result);
        expect(logsOf(result), msg).to.match(/only quotes a death/);
      }

      expect(this.variables.all).to.have.length(0);
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
      expect(this.currency.balanceOf(this.otherPlayers[0]!.player.id)).to.equal(0);

      // Real lines, as seen on live servers, with and without the log timestamp; other games; no line at all.
      const realKills = [
        kill,
        prisma,
        `2026-12-24T12:00:00 1234.567 INF ${prisma}`,
        'Entity zombieBoe 171 killed by Faker 123',
        "[CSMM_Patrons]entityKilled: Chat (from 'x (Steam_76561198000000001) killed zombie Boe with Club",
      ];
      for (const msg of realKills) ok(await mobKill(this, { msg }));
      ok(await mobKill(this));
      expect(statsOf(this, this.player.id)!.mobKills).to.equal(realKills.length + 1);

      const realDeaths = [
        "GMSG: Player 'Faker' died",
        '[PrismaCore]playerDied: Faker (Steam_76561198000000001) died @ -1899 40 -597',
        '2026-12-24T12:00:00 1234.567 INF [CSMM_Patrons]playerDied: Faker (Steam_76561198000000001) died @ 2815 34 4456',
        'Faker was killed by Kill Z Volume',
        'Faker#12414 died',
      ];
      for (const msg of realDeaths) ok(await death(this, undefined, { msg }));
      expect(statsOf(this, this.player.id)!.deaths).to.equal(realDeaths.length);
    },
  }),

  createModuleTest({
    name: 'mob kills are never dropped: two kills with the same timestamp, entity and weapon both count',
    module: MODULE,
    now: NOW,
    userConfig: { awardCurrency: true },
    test: async function () {
      const blast = { timestamp: ts(), entity: 'zombieBoe', weapon: 'Pipe Bomb' };
      ok(await mobKill(this, blast));
      ok(await mobKill(this, blast));
      ok(await mobKill(this, { ...blast, msg: '[PrismaCore]entityKilled: P (Steam_76561198000000001) killed zombie zombieBoe with Pipe Bomb' }));
      expect(statsOf(this, this.player.id)).to.include({ kills: 3, mobKills: 3, points: 3, currentStreak: 3 });
      expect(this.currency.balanceOf(this.player.id)).to.equal(3);
      // No row per event: one stats record and one streak counter, whatever the number of kills.
      expect(keysOf(this, this.player.id)).to.deep.equal(['kt_stats', 'kt_streak']);
    },
  }),

  createModuleTest({
    name: 'the same death delivered twice is counted and paid once, with one gate row per player',
    module: MODULE,
    now: NOW,
    userConfig: { awardCurrency: true, ...SHUTDOWN },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      seedStats(this, this.player.id, { kills: 7, pvpKills: 7, mobKills: 0, deaths: 0, points: 70, currentStreak: 7, bestStreak: 7 });

      // Handled twice at the same moment: the 3 second gate of the victim stops the second one.
      ok(await death(this, killer));
      const atOnce = await deathNow(this, killer);
      ok(atOnce);
      expect(logsOf(atOnce)).to.match(/already handled/);

      // Delivered again later (a retry): the timestamp of the last counted death stops it.
      const event = { timestamp: statsOf(this, this.player.id)!.lastDeathTs };
      const retry = await death(this, killer, event);
      ok(retry);
      expect(logsOf(retry)).to.match(/already handled/);

      expect(statsOf(this, this.player.id)).to.include({ deaths: 1, points: 65, currentStreak: 0 });
      expect(statsOf(this, killer.player.id)).to.include({ pvpKills: 1, points: 90 });
      expect(this.currency.balanceOf(killer.player.id)).to.equal(90);
      expect(broadcasts(this)).to.deep.equal(["Killer ended Victim's 7-kill streak (+80 points and 80 test coin)"]);

      // A real second death a few seconds later counts.
      ok(await death(this, killer));
      expect(statsOf(this, this.player.id)!.deaths).to.equal(2);
      expect(keysOf(this, this.player.id)).to.deep.equal(['kt_dg', 'kt_stats', 'kt_streak']);
      expect(keysOf(this, killer.player.id)).to.deep.equal([`kt_sd:${this.player.id}`, 'kt_stats', 'kt_streak']);
    },
  }),

  createModuleTest({
    name: 'two kills that read the same old stats get different streak values: the milestone is paid once',
    module: MODULE,
    now: NOW,
    userConfig: { awardCurrency: true, namedStreaksEnabled: true, namedStreaks: [{ kills: 5, name: 'Rampage', bonusPoints: 40 }] },
    test: async function () {
      const before = { kills: 4, pvpKills: 0, mobKills: 4, deaths: 0, points: 4, currentStreak: 4, bestStreak: 4 };
      seedStats(this, this.player.id, before);
      ok(await mobKill(this));
      expect(statsOf(this, this.player.id)!.points).to.equal(4 + 1 + 25 + 40);

      // The second handler still sees the stats record from before the first kill; the counter is at 5.
      seedLegacy(this, this.player.id, { ...before, streakV: 2 });
      ok(await mobKill(this));
      expect(statsOf(this, this.player.id)).to.include({ points: 4 + 1, currentStreak: 6 });
      expect(this.currency.balanceOf(this.player.id)).to.equal(66 + 1);
      expect(broadcasts(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    name: 'a kill saved while another handler works is not overwritten: the change is applied on the fresh record',
    module: MODULE,
    now: NOW,
    player: { name: 'Victim' },
    test: async function () {
      seedStats(this, this.player.id, { kills: 7, pvpKills: 0, mobKills: 7, deaths: 0, points: 40, currentStreak: 7, bestStreak: 7 });
      // Right after the death handler reads the stats it is about to change, a kill of the same player
      // lands (+1 kill, +30 points from a milestone bonus).
      let statsReads = 0;
      interleave(this, (keys) => {
        if (!keys.includes('kt_stats') || ++statsReads !== 2) return;
        const row = rowOf(this, 'kt_stats', this.player.id)!;
        const stored = JSON.parse(row.value) as Stats;
        row.value = JSON.stringify({ ...stored, kills: stored.kills + 1, mobKills: stored.mobKills + 1, points: stored.points + 30 });
      });

      ok(await death(this));
      expect(statsOf(this, this.player.id)).to.include({ kills: 8, mobKills: 8, deaths: 1, points: 40 + 30 - 5, currentStreak: 0 });
    },
  }),

  createModuleTest({
    name: 'when the atomic counter is not available, kills and deaths are still counted, without streak bonus or shutdown',
    module: MODULE,
    now: NOW,
    userConfig: { awardCurrency: true, ...SHUTDOWN, streakBonusInterval: 2, namedStreaksEnabled: true, namedStreaks: [{ kills: 1, name: 'First Blood', bonusPoints: 9 }] },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    setup: function () {
      this.client.stubs.variable.variableControllerIncrement!.rejects(new Error('Request failed with status code 404'));
    },
    test: async function () {
      const killer = this.otherPlayers[0]!;
      const first = await mobKill(this);
      ok(first);
      expect(logsOf(first)).to.match(/streak counter not available/);
      ok(await mobKill(this));
      expect(statsOf(this, this.player.id)).to.deep.equal({ kills: 2, pvpKills: 0, mobKills: 2, deaths: 0, points: 2, currentStreak: 2, bestStreak: 2 });

      seedLegacy(this, this.player.id, { kills: 9, pvpKills: 0, mobKills: 9, deaths: 0, points: 9, currentStreak: 9, bestStreak: 9, streakV: 2 });
      const died = await death(this, killer);
      ok(died);
      expect(logsOf(died)).to.match(/death gate not available/);
      expect(statsOf(this, this.player.id)).to.include({ deaths: 1, points: 4, currentStreak: 0 });
      expect(statsOf(this, killer.player.id)).to.include({ kills: 1, pvpKills: 1, points: 10, currentStreak: 1 });
      expect(this.currency.balanceOf(killer.player.id)).to.equal(10);
      expect(broadcasts(this)).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'module.json asks for Takaro 2.7.0, the first version with the atomic variable increment',
    module: MODULE,
    test: async function () {
      const manifest = JSON.parse(readFileSync(new URL('module.json', MODULE), 'utf8')) as { version: string; minTakaroVersion?: string };
      expect(manifest.version).to.equal('1.1.0');
      expect(manifest.minTakaroVersion).to.equal('2.7.0');
    },
  }),

  createModuleTest({
    name: 'a self-kill is a death, never a PvP kill or a shutdown',
    module: MODULE,
    now: NOW,
    userConfig: { awardCurrency: true, ...SHUTDOWN },
    test: async function () {
      seedStats(this, this.player.id, { kills: 7, pvpKills: 7, mobKills: 0, deaths: 0, points: 70, currentStreak: 7, bestStreak: 7 });
      ok(await death(this, { pog: this.pog, player: this.player }));
      // Some games leave the victim's gameId out of the event: the looked-up attacker is still the victim.
      deathGatePassed(this);
      ok(await this.runHook('on-death', { eventData: { attacker: { gameId: this.pog.gameId }, timestamp: ts() } }));

      expect(statsOf(this, this.player.id)).to.include({ deaths: 2, pvpKills: 7, kills: 7, points: 60, currentStreak: 0 });
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
      expect(broadcasts(this)).to.deep.equal([]);
    },
  }),

  // ---------------- named killstreaks ----------------
  createModuleTest({
    name: 'named killstreaks are announced with their bonus; a streak bonus on the same kill is one message',
    module: MODULE,
    now: NOW,
    userConfig: {
      awardCurrency: true,
      namedStreaksEnabled: true,
      namedStreaks: [
        { kills: 3, name: 'Killing Spree', bonusPoints: 15 },
        { kills: 5, name: 'Rampage', bonusPoints: 0 },
      ],
    },
    player: { name: 'Hunter' },
    test: async function () {
      for (let i = 0; i < 5; i++) ok(await mobKill(this));

      expect(broadcasts(this)).to.deep.equal([
        'Hunter is on a 3-kill streak: Killing Spree! (+15 points and 15 test coin)',
        'Hunter is on a 5-kill streak: Rampage! (+25 points and 25 test coin)',
      ]);
      expect(statsOf(this, this.player.id)!.points).to.equal(5 + 15 + 25);
      expect(this.currency.balanceOf(this.player.id)).to.equal(45);
    },
  }),

  createModuleTest({
    name: 'named killstreaks: default list, no bonus by default, streakBroadcast off keeps them quiet',
    module: MODULE,
    now: NOW,
    userConfig: { namedStreaksEnabled: true, streakBonusPoints: 0 },
    player: { name: 'Hunter' },
    otherPlayers: [{ name: 'Prey' }],
    test: async function () {
      seedStats(this, this.player.id, { kills: 2, pvpKills: 0, mobKills: 2, deaths: 0, points: 2, currentStreak: 2, bestStreak: 2 });
      ok(await mobKill(this));
      expect(broadcasts(this)).to.deep.equal(['Hunter is on a 3-kill streak: Killing Spree!']);
      expect(statsOf(this, this.player.id)!.points).to.equal(3);
    },
  }),

  createModuleTest({
    name: 'named killstreaks: duplicate and nameless entries are skipped with a clear log',
    module: MODULE,
    now: NOW,
    userConfig: {
      namedStreaksEnabled: true,
      namedStreaks: [
        { kills: 2, name: 'Double Kill', bonusPoints: 5 },
        { kills: 2, name: 'Second Double', bonusPoints: 500 },
        { kills: 1, name: '   ', bonusPoints: 500 },
      ],
    },
    player: { name: 'Hunter' },
    test: async function () {
      const first = await mobKill(this);
      ok(first);
      expect(logsOf(first)).to.match(/skipping a second named streak for 2 kills/);
      expect(logsOf(first)).to.match(/skipping a named streak that needs whole/);
      ok(await mobKill(this));
      expect(broadcasts(this)).to.deep.equal(['Hunter is on a 2-kill streak: Double Kill! (+5 points)']);
      expect(statsOf(this, this.player.id)!.points).to.equal(7);
    },
  }),

  createModuleTest({
    name: 'a broken namedStreaks value falls back to the default list instead of failing the hook',
    module: MODULE,
    now: NOW,
    userConfig: { namedStreaksEnabled: true },
    player: { name: 'Hunter' },
    setup: function () {
      (this.installation.userConfig as Record<string, unknown>).namedStreaks = '{not json';
      (this.installation.userConfig as Record<string, unknown>).shutdownBonusPoints = -50;
      (this.installation.userConfig as Record<string, unknown>).shutdownBonusMax = 'lots';
      (this.installation.userConfig as Record<string, unknown>).shutdownEnabled = true;
    },
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      seedStats(this, this.player.id, { kills: 2, pvpKills: 0, mobKills: 2, deaths: 0, points: 2, currentStreak: 2, bestStreak: 2 });
      const result = await mobKill(this);
      ok(result);
      expect(logsOf(result)).to.match(/namedStreaks is not valid JSON/);
      expect(broadcasts(this)).to.deep.equal(['Hunter is on a 3-kill streak: Killing Spree!']);

      // A negative shutdown bonus counts as 0: the killer never loses points for a shutdown.
      seedStats(this, this.player.id, { kills: 9, pvpKills: 0, mobKills: 9, deaths: 0, points: 9, currentStreak: 9, bestStreak: 9 });
      ok(await death(this, killer));
      expect(statsOf(this, killer.player.id)!.points).to.equal(10);
      expect(broadcasts(this)[1]).to.equal("Killer ended Hunter's 9-kill streak");
    },
  }),

  createModuleTest({
    name: 'streakKillTypes pvp: mob kills give points but no streak or bonus, PvP kills do',
    module: MODULE,
    now: NOW,
    userConfig: { streakKillTypes: 'pvp', streakBonusInterval: 1, streakBonusPoints: 5, namedStreaksEnabled: true, namedStreaks: [{ kills: 1, name: 'First Blood', bonusPoints: 3 }] },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      ok(await mobKill(this));
      ok(await mobKill(this));
      expect(statsOf(this, this.player.id)).to.deep.equal({ kills: 2, pvpKills: 0, mobKills: 2, deaths: 0, points: 2, currentStreak: 0, bestStreak: 0 });
      expect(broadcasts(this)).to.deep.equal([]);

      ok(await death(this, killer));
      expect(statsOf(this, killer.player.id)).to.include({ pvpKills: 1, currentStreak: 1, bestStreak: 1, points: 18 });
      expect(broadcasts(this)).to.deep.equal(['Killer is on a 1-kill streak: First Blood! (+8 points)']);
    },
  }),

  // ---------------- shutdown bonus ----------------
  createModuleTest({
    name: 'shutdown: the killer of a player on a streak gets flat + per-kill points, capped, and the server hears it',
    module: MODULE,
    now: NOW,
    userConfig: { ...SHUTDOWN, awardCurrency: true },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      seedStats(this, this.player.id, { kills: 5, pvpKills: 5, mobKills: 0, deaths: 0, points: 50, currentStreak: 5, bestStreak: 5 });
      ok(await death(this, killer));
      // 25 flat + 5 x 10 = 75, under the cap of 80.
      expect(statsOf(this, killer.player.id)!.points).to.equal(10 + 75);
      expect(this.currency.balanceOf(killer.player.id)).to.equal(85);
      expect(broadcasts(this)).to.deep.equal(["Killer ended Victim's 5-kill streak (+75 points and 75 test coin)"]);
      expect(statsOf(this, this.player.id)!.currentStreak).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'shutdown: not for a short streak, a mob death, an unknown attacker, or when streaks do not reset',
    module: MODULE,
    now: NOW,
    userConfig: SHUTDOWN,
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      const streak = (n: number) => seedStats(this, this.player.id, { kills: n, pvpKills: n, mobKills: 0, deaths: 0, points: 100, currentStreak: n, bestStreak: n });

      streak(4);
      ok(await death(this, killer));
      expect(statsOf(this, killer.player.id)!.points).to.equal(10);

      streak(9);
      ok(await death(this));
      ok(await this.runHook('on-death', { eventData: { player: { gameId: this.pog.gameId }, attacker: { gameId: 'nobody' }, timestamp: ts() } }));
      ok(await this.runHook('on-death', { eventData: { player: { gameId: this.pog.gameId }, attacker: { name: 'zombieBoe' }, timestamp: ts() } }));
      expect(statsOf(this, killer.player.id)!.points).to.equal(10);
      expect(broadcasts(this)).to.deep.equal([]);

      (this.installation.userConfig as Record<string, unknown>).streakResetOnDeath = false;
      streak(9);
      ok(await death(this, killer));
      expect(statsOf(this, this.player.id)!.currentStreak).to.equal(9);
      expect(statsOf(this, killer.player.id)!.points).to.equal(20);
      expect(broadcasts(this)).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'shutdown: the same killer gets no second bonus on the same victim inside the cooldown, another killer is not blocked by it',
    module: MODULE,
    now: NOW,
    userConfig: { ...SHUTDOWN, shutdownCooldownMinutes: 30 },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }, { name: 'Other' }],
    test: async function () {
      const [killer, other] = [this.otherPlayers[0]!, this.otherPlayers[1]!];
      const streak = () => seedStats(this, this.player.id, { kills: 6, pvpKills: 6, mobKills: 0, deaths: 0, points: 100, currentStreak: 6, bestStreak: 6 });

      streak();
      ok(await death(this, killer));
      expect(statsOf(this, killer.player.id)!.points).to.equal(10 + 80);

      streak();
      const second = await death(this, killer);
      ok(second);
      expect(logsOf(second)).to.match(/inside the cooldown/);
      expect(statsOf(this, killer.player.id)!.points).to.equal(10 + 80 + 10);
      expect(broadcasts(this)).to.have.length(1);
      // The streak is over all the same: it cannot be collected by the next killer.
      expect(counterOf(this, this.player.id)).to.equal(0);

      streak();
      ok(await death(this, other));
      expect(statsOf(this, other.player.id)!.points).to.equal(10 + 80);
    },
  }),

  createModuleTest({
    name: 'shutdown: a streak is paid once, and a kill that ends no streak does not use up the cooldown',
    module: MODULE,
    now: NOW,
    userConfig: { ...SHUTDOWN, shutdownCooldownMinutes: 30 },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }, { name: 'Other' }],
    test: async function () {
      const [killer, other] = [this.otherPlayers[0]!, this.otherPlayers[1]!];
      const stats = { kills: 6, pvpKills: 6, mobKills: 0, deaths: 0, points: 100, currentStreak: 6, bestStreak: 6 };
      seedStats(this, this.player.id, stats);
      ok(await death(this, killer));
      expect(statsOf(this, killer.player.id)!.points).to.equal(90);

      // A second handler that still sees the stats record with the streak; the counter was already taken.
      seedLegacy(this, this.player.id, { ...stats, streakV: 2 });
      ok(await death(this, other));
      expect(statsOf(this, other.player.id)!.points).to.equal(10);
      expect(broadcasts(this)).to.have.length(1);
      expect(statsOf(this, this.player.id)!.currentStreak).to.equal(0);
      // Other paid no cooldown for nothing: the next real streak of this victim is theirs.
      expect(keysOf(this, other.player.id)).to.not.include(`kt_sd:${this.player.id}`);
      seedStats(this, this.player.id, stats);
      ok(await death(this, other));
      expect(statsOf(this, other.player.id)!.points).to.equal(10 + 10 + 80);
    },
  }),

  createModuleTest({
    name: 'shutdown: two deaths that take the same streak at the same instant: one gets it, the counter never goes negative',
    module: MODULE,
    now: NOW,
    userConfig: { ...SHUTDOWN, shutdownCooldownMinutes: 0 },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      seedStats(this, this.player.id, { kills: 6, pvpKills: 6, mobKills: 0, deaths: 0, points: 100, currentStreak: 6, bestStreak: 6 });
      // This handler reads the counter at 6; before it subtracts, the other handler has taken the 6.
      interleave(this, (keys) => {
        if (keys.includes('kt_streak')) rowOf(this, 'kt_streak', this.player.id)!.value = '0';
      });

      ok(await death(this, killer));
      expect(statsOf(this, killer.player.id)!.points).to.equal(10);
      expect(broadcasts(this)).to.deep.equal([]);
      expect(counterOf(this, this.player.id)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'shutdown: a kill by the victim that lands while the death is handled cannot bring the streak back',
    module: MODULE,
    now: NOW,
    userConfig: { ...SHUTDOWN, shutdownCooldownMinutes: 0 },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }, { name: 'Other' }],
    test: async function () {
      const [killer, other] = [this.otherPlayers[0]!, this.otherPlayers[1]!];
      const stats = { kills: 6, pvpKills: 6, mobKills: 0, deaths: 0, points: 100, currentStreak: 6, bestStreak: 6 };
      seedStats(this, this.player.id, stats);
      ok(await death(this, killer));
      expect(statsOf(this, killer.player.id)!.points).to.equal(90);

      // The victim's own kill handler, started before the death, now writes its old picture of the record.
      seedLegacy(this, this.player.id, { ...stats, kills: 7, currentStreak: 7, bestStreak: 7, streakV: 2 });
      expect(counterOf(this, this.player.id)).to.equal(0);

      ok(await death(this, other));
      expect(statsOf(this, other.player.id)!.points).to.equal(10);
      expect(broadcasts(this)).to.have.length(1);
      // The next kill of the victim starts a new streak at 1.
      ok(await mobKill(this));
      expect(statsOf(this, this.player.id)!.currentStreak).to.equal(1);
    },
  }),

  // ---------------- Discord kill feed ----------------
  createModuleTest({
    name: 'Discord feed: kill, streak and shutdown go out as one message, names cannot ping or format',
    module: MODULE,
    now: NOW,
    userConfig: { ...SHUTDOWN, discordChannelId: ' 123456789012345678 ', namedStreaksEnabled: true, namedStreaks: [{ kills: 3, name: 'Killing Spree', bonusPoints: 5 }] },
    player: { name: '@everyone **Victim**' },
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      seedStats(this, this.player.id, { kills: 6, pvpKills: 6, mobKills: 0, deaths: 0, points: 100, currentStreak: 6, bestStreak: 6 });
      seedStats(this, killer.player.id, { kills: 2, pvpKills: 2, mobKills: 0, deaths: 0, points: 20, currentStreak: 2, bestStreak: 2 });
      ok(await death(this, killer));

      const victim = '@\u200beveryone \\*\\*Victim\\*\\*';
      expect(discordCalls(this)).to.deep.equal([
        [
          '123456789012345678',
          {
            message: [
              `⚔️ **Killer** killed **${victim}**`,
              '🔥 **Killer** is on a 3-kill streak: **Killing Spree**! (+5 points)',
              `🛑 **Killer** ended **${victim}**'s 6-kill streak (+80 points)`,
            ].join('\n'),
          },
        ],
      ]);
      // In-game texts stay plain: no emoji, one line each.
      for (const line of broadcasts(this)) expect(line).to.match(/^[\x20-\x7e]+$/);
    },
  }),

  createModuleTest({
    name: 'Discord feed: each toggle switches its line off, mob streak milestones are posted, no channel means no post',
    module: MODULE,
    now: NOW,
    userConfig: { ...SHUTDOWN, discordChannelId: '123', discordPostPvpKills: false, discordPostShutdowns: false, streakBonusInterval: 2 },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      ok(await mobKill(this));
      expect(discordCalls(this)).to.have.length(0);
      ok(await mobKill(this));
      expect(discordCalls(this)).to.deep.equal([['123', { message: '🔥 **Victim** is on a 2-kill streak! (+25 points)' }]]);

      seedStats(this, this.player.id, { kills: 6, pvpKills: 6, mobKills: 0, deaths: 0, points: 100, currentStreak: 6, bestStreak: 6 });
      ok(await death(this, killer));
      expect(discordCalls(this)).to.have.length(1);

      (this.installation.userConfig as Record<string, unknown>).discordPostStreaks = false;
      ok(await death(this, killer));
      expect(discordCalls(this)).to.have.length(1);

      (this.installation.userConfig as Record<string, unknown>).discordPostPvpKills = true;
      (this.installation.userConfig as Record<string, unknown>).discordChannelId = '';
      ok(await death(this, killer));
      expect(discordCalls(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    name: 'Discord feed: the plain every-N bonus names the currency when points are paid as currency',
    module: MODULE,
    now: NOW,
    userConfig: { awardCurrency: true, discordChannelId: '123', discordPostPvpKills: false, streakBonusInterval: 2 },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    test: async function () {
      const killer = this.otherPlayers[0]!;
      ok(await mobKill(this));
      ok(await mobKill(this));
      seedStats(this, killer.player.id, { kills: 1, pvpKills: 1, mobKills: 0, deaths: 0, points: 10, currentStreak: 1, bestStreak: 1 });
      ok(await death(this, killer));
      expect(discordCalls(this)).to.deep.equal([
        ['123', { message: '🔥 **Victim** is on a 2-kill streak! (+25 points and 25 test coin)' }],
        ['123', { message: '🔥 **Killer** is on a 2-kill streak! (+25 points and 25 test coin)' }],
      ]);
    },
  }),

  createModuleTest({
    name: 'Discord feed: a failing Discord never breaks stats, points or currency',
    module: MODULE,
    now: NOW,
    userConfig: { ...SHUTDOWN, awardCurrency: true, discordChannelId: '123' },
    player: { name: 'Victim' },
    otherPlayers: [{ name: 'Killer' }],
    setup: function () {
      this.client.stubs.discord.discordControllerSendMessage!.rejects(new Error('Missing Access'));
    },
    test: async function () {
      const killer = this.otherPlayers[0]!;
      seedStats(this, this.player.id, { kills: 6, pvpKills: 6, mobKills: 0, deaths: 0, points: 100, currentStreak: 6, bestStreak: 6 });
      const result = await death(this, killer);
      ok(result);
      expect(logsOf(result)).to.match(/Discord kill feed failed/);
      expect(statsOf(this, killer.player.id)).to.include({ pvpKills: 1, points: 90 });
      expect(this.currency.balanceOf(killer.player.id)).to.equal(90);
      expect(statsOf(this, this.player.id)).to.include({ deaths: 1, currentStreak: 0 });
    },
  }),

  // ---------------- commands ----------------
  createModuleTest({
    name: 'killstreaks lists the top current streaks with their names, one message per line',
    module: MODULE,
    now: NOW,
    userConfig: { namedStreaksEnabled: true },
    player: { name: 'Me' },
    otherPlayers: [{ name: 'Alice' }, { name: 'Bob' }, { name: 'Carol' }],
    test: async function () {
      const [alice, bob, carol] = this.otherPlayers;
      seedStats(this, alice!.player.id, { currentStreak: 12, bestStreak: 12 });
      seedStats(this, bob!.player.id, { currentStreak: 1, bestStreak: 30 });
      seedStats(this, carol!.player.id, { currentStreak: 0, bestStreak: 9 });
      seedStats(this, this.player.id, { currentStreak: 4, bestStreak: 6 });

      ok(await this.runCommand('killstreaks'));
      expect(this.pms()).to.deep.equal([
        '=== Top kill streaks right now (all kills) ===',
        '#1 Alice: 12 kills (Unstoppable)',
        '#2 Me: 4 kills (Killing Spree)',
        '#3 Bob: 1 kill',
        'Your streak: 4 (Killing Spree) | Best: 6 | Next: Rampage at 5 kills',
      ]);
    },
  }),

  createModuleTest({
    name: 'killstreaks with no streaks, and without the permission',
    module: MODULE,
    now: NOW,
    settings: { commandPrefix: '!' },
    permissions: [{ permission: 'KILL_TRACKER_VIEW_STATS' }],
    test: async function () {
      ok(await this.runCommand('killstreaks'));
      expect(this.pms()).to.deep.equal([
        'Nobody is on a kill streak right now.',
        'Your streak: 0 | Best: 0',
        'Get a kill to start a streak. !stats shows all your numbers.',
      ]);
    },
  }),

  createModuleTest({
    name: 'killstreaks, stats and top need the view permission',
    module: MODULE,
    now: NOW,
    permissions: [],
    test: async function () {
      expect(this.userError(await this.runCommand('killstreaks'))).to.equal('You do not have permission to view kill streaks.');
      expect(this.userError(await this.runCommand('stats'))).to.equal('You do not have permission to view kill stats.');
      expect(this.userError(await this.runCommand('leaderboard'))).to.equal('You do not have permission to view the leaderboard.');
      expect(this.pms()).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'stats and top send one message per line and use the command prefix of the server',
    module: MODULE,
    now: NOW,
    settings: { commandPrefix: '@' },
    userConfig: { leaderboardPageSize: 1 },
    player: { name: 'Me' },
    otherPlayers: [{ name: 'Alice' }],
    test: async function () {
      seedStats(this, this.player.id, { kills: 3, pvpKills: 1, mobKills: 2, deaths: 1, points: 12, currentStreak: 2, bestStreak: 3 });
      seedStats(this, this.otherPlayers[0]!.player.id, { kills: 9, pvpKills: 9, mobKills: 0, deaths: 0, points: 90, currentStreak: 9, bestStreak: 9 });

      ok(await this.runCommand('stats'));
      expect(this.pms()).to.deep.equal([
        '=== Kill Stats: Me — Season 1 ===',
        'Points: 12 | Rank: #2/2',
        'Kills: 3 (PvP: 1 | Mob: 2)',
        'Deaths: 1 | K/D: 3.00',
        'Current Streak: 2 | Best Streak: 3',
      ]);

      ok(await this.runCommand('leaderboard'));
      expect(this.pms().slice(5)).to.deep.equal([
        '=== Top Players (Season 1) — Page 1/2 ===',
        '#1 Alice | 90 pts | K/D: 9 (no deaths)',
        'Use @top 2 to see the next page.',
      ]);
      for (const line of this.pms()) expect(line).to.not.include('\n');
    },
  }),

  createModuleTest({
    name: 'resetstats reads a player name with spaces from the chat line, and shows usage with the prefix',
    module: MODULE,
    now: NOW,
    settings: { commandPrefix: '@' },
    player: { name: 'Admin' },
    otherPlayers: [{ name: 'John Doe' }],
    test: async function () {
      const john = this.otherPlayers[0]!;
      seedStats(this, john.player.id, { kills: 9, points: 90, currentStreak: 4 });
      this.client.stubs.player.playerControllerSearch!.callsFake(async () => ({ data: { data: [john.player], meta: {} } }) as never);

      const usage = await this.runCommand('resetstats');
      expect(this.userError(usage)).to.match(/^Please specify a target\. Use "@resetstats all"/);

      ok(await this.runCommand('resetstats', { player: 'John' }, { chatMessage: '@resetstats John Doe' }));
      expect(statsOf(this, john.player.id)).to.equal(null);
      expect(rowOf(this, 'kt_streak', john.player.id), 'streak counter after a reset').to.equal(undefined);
      expect(this.pms()).to.deep.equal(['Kill stats for "John Doe" have been reset (Season 1).']);
    },
  }),

  createModuleTest({
    name: 'the default config is valid: every new feature is off',
    module: MODULE,
    now: NOW,
    test: async function () {
      expect(this.installation.userConfig).to.include({
        streakKillTypes: 'all',
        namedStreaksEnabled: false,
        shutdownEnabled: false,
        discordChannelId: '',
      });
    },
  }),
];

describe('kill-tracker', () => {
  for (const t of tests) t.run();
});
