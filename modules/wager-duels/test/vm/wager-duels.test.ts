import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const ECONOMY_ON = { economyEnabled: 'true' };
const NOW = new Date('2026-12-04T12:00:00.000Z');
const MIN = 60000;
const iso = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

type Duel = Record<string, unknown>;

function duelRows(t: ModuleTest) {
  return t.variables.all.filter((r) => r.key === 'wager_duel' && r.moduleId === t.moduleId);
}
function duels(t: ModuleTest): Duel[] {
  return duelRows(t).map((r) => JSON.parse(r.value));
}
function gate(t: ModuleTest, key: string, playerId?: string) {
  return t.variables.all.find((r) => r.key === key && r.moduleId === t.moduleId && (playerId ? r.playerId === playerId : true));
}
function seed(t: ModuleTest, key: string, value: string, playerId?: string, expiresAt?: string) {
  t.variables.insert({ key, value, gameServerId: t.gameServerId, moduleId: t.moduleId, playerId, expiresAt });
}

/** A duel from otherPlayers[0] (challenger "Chal") against the acting player ("Me"). */
function seedDuel(t: ModuleTest, extra: Duel = {}, challengerIndex = 0) {
  const c = t.otherPlayers[challengerIndex].pog;
  const duel = {
    id: 'd1',
    status: 'pending',
    stake: 100,
    challengerId: c.playerId,
    challengerName: 'Chal',
    challengerGameId: c.gameId,
    targetId: t.pog.playerId,
    targetName: 'Me',
    targetGameId: t.pog.gameId,
    createdAt: iso(-1 * MIN),
    acceptBy: iso(1 * MIN),
    fightEndsAt: null,
    armed: false,
    held: { challenger: false, target: false },
    ...extra,
  };
  seed(t, 'wager_duel', JSON.stringify(duel), c.playerId);
  seed(t, 'wager_slot', '1', c.playerId, iso(60 * MIN));
  if (duel.status === 'pending') seed(t, 'wager_incoming', '1', t.pog.playerId, iso(3 * MIN));
  else seed(t, 'wager_slot', '1', t.pog.playerId, iso(60 * MIN));
  return duel;
}
const ARMED = { status: 'active', armed: true, fightEndsAt: iso(5 * MIN), held: { challenger: true, target: true } };

const broadcasts = (t: ModuleTest) => t.messages.filter((m) => m.recipientGameId === undefined).map((m) => m.message);
const deathOf = (victimGameId: string, killerGameId: string) => ({
  eventData: { player: { gameId: victimGameId, name: 'Me' }, attacker: { gameId: killerGameId, name: 'Chal' } },
});
const base = {
  module: MODULE,
  settings: ECONOMY_ON,
  now: NOW,
  player: { name: 'Me' },
};

const tests = [
  // ---------------- wager ----------------
  createModuleTest({
    ...base,
    name: 'wager creates a pending challenge, takes no money and tells both players',
    currency: 500,
    otherPlayers: [{ name: 'Foe', online: true, currency: 500 }],
    test: async function () {
      const foe = this.otherPlayers[0].pog;
      const result = await this.runCommand('wager', { target: foe, amount: 100 });
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(500);
      const [d] = duels(this);
      expect(d).to.include({ status: 'pending', stake: 100, challengerId: this.pog.playerId, targetId: foe.playerId, acceptBy: iso(2 * MIN) });
      expect(gate(this, 'wager_slot', this.pog.playerId)).to.exist;
      expect(gate(this, 'wager_incoming', foe.playerId)).to.exist;
      expect(gate(this, 'wager_cooldown', this.pog.playerId)).to.exist;
      expect(this.pms()).to.deep.equal(['You challenged Foe to a wager duel for 100 test coin. They have 2m to accept.']);
      expect(this.client.pmsTo(foe.gameId)).to.deep.equal([
        'Me challenges you to a PvP duel for 100 test coin each. Winner takes the pot.',
        'Type /acceptwager within 2m to fight, or /declinewager to say no.',
      ]);
    },
  }),

  ...(
    [
      ['against yourself', 'self', 100, 'You cannot wager against yourself.'],
      ['below the minimum', 'foe', 5, 'The smallest wager is 10 test coin.'],
      ['above the maximum', 'foe', 20000, 'The biggest wager is 10,000 test coin.'],
      ['with a fraction', 'foe', 10.5, 'The amount must be a whole number above 0. Usage: /wager <player> <amount>'],
      ['with a negative amount', 'foe', -50, 'The amount must be a whole number above 0. Usage: /wager <player> <amount>'],
      ['with more than you have', 'foe', 600, 'You need 600 test coin to make this wager. You have 500 test coin.'],
    ] as const
  ).map(([what, who, amount, error]) =>
    createModuleTest({
      ...base,
      name: `wager ${what} is refused and changes nothing`,
      currency: 500,
      otherPlayers: [{ name: 'Foe', online: true, currency: 500 }],
      test: async function () {
        const target = who === 'self' ? this.pog : this.otherPlayers[0].pog;
        const result = await this.runCommand('wager', { target, amount });
        expect(result.success).to.be.false;
        expect(this.userError(result)).to.equal(error);
        expect(this.variables.all).to.have.length(0);
      },
    }),
  ),

  createModuleTest({
    ...base,
    name: 'wager against an offline player is refused',
    currency: 500,
    otherPlayers: [{ name: 'Foe', online: false }],
    test: async function () {
      const result = await this.runCommand('wager', { target: this.otherPlayers[0].pog, amount: 100 });
      expect(this.userError(result)).to.equal('Foe is not online.');
    },
  }),

  createModuleTest({
    ...base,
    name: 'wager needs the permission',
    permissions: [],
    currency: 500,
    otherPlayers: [{ name: 'Foe', online: true }],
    test: async function () {
      const result = await this.runCommand('wager', { target: this.otherPlayers[0].pog, amount: 100 });
      expect(this.userError(result)).to.equal('You do not have permission to use wager duels.');
    },
  }),

  createModuleTest({
    ...base,
    name: 'wager is refused when the economy is off',
    settings: { economyEnabled: 'false' },
    currency: 500,
    otherPlayers: [{ name: 'Foe', online: true }],
    test: async function () {
      const result = await this.runCommand('wager', { target: this.otherPlayers[0].pog, amount: 100 });
      expect(this.userError(result)).to.equal('The economy is turned off on this server, so wager duels are not available.');
    },
  }),

  createModuleTest({
    ...base,
    name: 'a second wager while one is open is refused (one duel per player)',
    userConfig: { cooldownMinutes: 0 },
    currency: 500,
    otherPlayers: [
      { name: 'Foe', online: true },
      { name: 'Other', online: true },
    ],
    test: async function () {
      const first = await this.runCommand('wager', { target: this.otherPlayers[0].pog, amount: 100 });
      expect(first.success, JSON.stringify(first.logs)).to.be.true;
      const second = await this.runCommand('wager', { target: this.otherPlayers[1].pog, amount: 100 });
      expect(this.userError(second)).to.equal('You already have a wager duel. Check it with /wagers.');
      expect(duels(this)).to.have.length(1);
      expect(gate(this, 'wager_incoming', this.otherPlayers[1].pog.playerId)).to.equal(undefined);
    },
  }),

  createModuleTest({
    ...base,
    name: 'the cooldown blocks a new challenge right after the last one',
    currency: 500,
    otherPlayers: [{ name: 'Foe', online: true }],
    setup: function () {
      seed(this, 'wager_cooldown', '1', this.pog.playerId, iso(3 * MIN));
    },
    test: async function () {
      const result = await this.runCommand('wager', { target: this.otherPlayers[0].pog, amount: 100 });
      expect(this.userError(result)).to.equal('You made a wager recently. Wait a few minutes before the next one.');
      expect(gate(this, 'wager_slot', this.pog.playerId)).to.equal(undefined);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a target with a challenge already waiting cannot be challenged; my gates are released',
    currency: 500,
    otherPlayers: [{ name: 'Foe', online: true }],
    setup: function () {
      seed(this, 'wager_incoming', '1', this.otherPlayers[0].pog.playerId, iso(2 * MIN));
    },
    test: async function () {
      const result = await this.runCommand('wager', { target: this.otherPlayers[0].pog, amount: 100 });
      expect(this.userError(result)).to.equal('Foe already has a challenge waiting. Try again later.');
      expect(gate(this, 'wager_slot', this.pog.playerId)).to.equal(undefined);
      expect(gate(this, 'wager_cooldown', this.pog.playerId)).to.equal(undefined);
      expect(duels(this)).to.have.length(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a target already in a duel cannot be challenged',
    currency: 500,
    otherPlayers: [{ name: 'Foe', online: true }],
    setup: function () {
      seed(this, 'wager_slot', '1', this.otherPlayers[0].pog.playerId, iso(30 * MIN));
    },
    test: async function () {
      const result = await this.runCommand('wager', { target: this.otherPlayers[0].pog, amount: 100 });
      expect(this.userError(result)).to.equal('Foe is already in a wager duel.');
      expect(gate(this, 'wager_slot', this.pog.playerId)).to.equal(undefined);
    },
  }),

  // ---------------- accept ----------------
  createModuleTest({
    ...base,
    name: 'accept holds both stakes, arms the duel and announces it',
    currency: 300,
    otherPlayers: [{ name: 'Chal', online: true, currency: 300 }],
    setup: function () {
      seedDuel(this);
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      const result = await this.runCommand('accept-wager');
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(200);
      expect(this.currency.balanceOf(chal.playerId)).to.equal(200);
      const [d] = duels(this);
      expect(d).to.deep.include({ status: 'active', armed: true, fightEndsAt: iso(10 * MIN), held: { challenger: true, target: true } });
      expect(gate(this, 'wager_slot', this.pog.playerId)).to.exist;
      expect(gate(this, 'wager_incoming', this.pog.playerId)).to.equal(undefined);
      expect(this.pms()[0]).to.equal('Wager duel on: Chal vs Me, pot 200 test coin. Kill your opponent within 10m.');
      expect(broadcasts(this)).to.deep.equal(['Wager duel: Chal vs Me for a 200 test coin pot!']);
      expect(this.client.stubs.gameserver.gameServerControllerTeleportPlayer!.called).to.be.false;
    },
  }),

  createModuleTest({
    ...base,
    name: 'accept when the challenger cannot pay takes nothing and closes the duel',
    currency: 300,
    otherPlayers: [{ name: 'Chal', online: true, currency: 50 }],
    setup: function () {
      seedDuel(this);
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      const result = await this.runCommand('accept-wager');
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(300);
      expect(this.currency.balanceOf(chal.playerId)).to.equal(50);
      expect(duels(this)).to.have.length(0);
      expect(gate(this, 'wager_slot', this.pog.playerId)).to.equal(undefined);
      expect(gate(this, 'wager_slot', chal.playerId)).to.equal(undefined);
      expect(this.pms()).to.deep.equal(['Chal cannot cover the 100 test coin stake. The duel is off.']);
    },
  }),

  createModuleTest({
    ...base,
    name: 'accept when the target cannot pay refunds the challenger',
    currency: 40,
    otherPlayers: [{ name: 'Chal', online: true, currency: 300 }],
    setup: function () {
      seedDuel(this);
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      const result = await this.runCommand('accept-wager');
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(40);
      expect(this.currency.balanceOf(chal.playerId)).to.equal(300);
      expect(duels(this)).to.have.length(0);
      expect(this.client.pmsTo(chal.gameId)).to.deep.equal([
        'Me cannot cover the 100 test coin stake. The duel is off. Your 100 test coin is refunded.',
      ]);
    },
  }),

  createModuleTest({
    ...base,
    name: 'accept twice: the second is refused and nothing is taken twice',
    currency: 300,
    otherPlayers: [{ name: 'Chal', online: true, currency: 300 }],
    setup: function () {
      seedDuel(this);
    },
    test: async function () {
      const [a, b] = await Promise.all([this.runCommand('accept-wager'), this.runCommand('accept-wager')]);
      expect([a.success, b.success].filter(Boolean)).to.have.length(1);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(200);
      expect(this.currency.balanceOf(this.otherPlayers[0].pog.playerId)).to.equal(200);
    },
  }),

  createModuleTest({
    ...base,
    name: 'accept after a decline/expiry took the open gate is refused and releases my slot',
    currency: 300,
    otherPlayers: [{ name: 'Chal', online: true, currency: 300 }],
    setup: function () {
      seedDuel(this);
      seed(this, 'wager_open:d1', '1', undefined, iso(60 * MIN));
    },
    test: async function () {
      const result = await this.runCommand('accept-wager');
      expect(this.userError(result)).to.equal('The challenge from Chal was just cancelled.');
      expect(gate(this, 'wager_slot', this.pog.playerId)).to.equal(undefined);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(300);
    },
  }),

  createModuleTest({
    ...base,
    name: 'accept with an own open challenge points to cancelwager',
    currency: 300,
    otherPlayers: [{ name: 'Chal', online: true }, { name: 'Third' }],
    setup: function () {
      seedDuel(this);
      const third = this.otherPlayers[1].pog;
      seed(this, 'wager_duel', JSON.stringify({ id: 'd2', status: 'pending', stake: 10, challengerId: this.pog.playerId, targetId: third.playerId, targetName: 'Third', acceptBy: iso(MIN) }), this.pog.playerId);
      seed(this, 'wager_slot', '1', this.pog.playerId, iso(60 * MIN));
    },
    test: async function () {
      const result = await this.runCommand('accept-wager');
      expect(this.userError(result)).to.equal('You have your own open challenge to Third. Cancel it with /cancelwager first.');
    },
  }),

  createModuleTest({
    ...base,
    name: 'accept with nothing waiting is refused',
    currency: 300,
    test: async function () {
      const result = await this.runCommand('accept-wager');
      expect(this.userError(result)).to.equal('Nobody has challenged you to a wager duel right now.');
    },
  }),

  createModuleTest({
    ...base,
    name: 'accept teleports both players to the arena spots',
    userConfig: { arenaSpot1: '10 64 -20', arenaSpot2: '30,64,-20' },
    currency: 300,
    otherPlayers: [{ name: 'Chal', online: true, currency: 300 }],
    setup: function () {
      seedDuel(this);
    },
    test: async function () {
      const result = await this.runCommand('accept-wager');
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      const calls = this.client.stubs.gameserver.gameServerControllerTeleportPlayer!.getCalls().map((c) => [c.args[1], c.args[2]]);
      expect(calls).to.deep.equal([
        [this.otherPlayers[0].pog.playerId, { x: 10, y: 64, z: -20 }],
        [this.pog.playerId, { x: 30, y: 64, z: -20 }],
      ]);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a failing arena teleport does not stop the duel',
    userConfig: { arenaSpot1: '10 64 -20', arenaSpot2: '30 64 -20' },
    currency: 300,
    otherPlayers: [{ name: 'Chal', online: true, currency: 300 }],
    setup: function () {
      seedDuel(this);
      this.client.stubs.gameserver.gameServerControllerTeleportPlayer!.rejects(new Error('not supported'));
    },
    test: async function () {
      const result = await this.runCommand('accept-wager');
      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.pms()).to.include('The arena teleport did not work here. Fight where you are.');
      expect(duels(this)[0]).to.include({ armed: true });
    },
  }),

  // ---------------- kills ----------------
  createModuleTest({
    ...base,
    name: 'the duelist who kills the other wins the pot minus the house cut, once',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, ARMED);
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      const r1 = await this.runHook('on-player-death', deathOf(this.pog.gameId, chal.gameId));
      expect(r1.success, JSON.stringify(r1.logs)).to.be.true;
      // pot 200, cut 5% = 10
      expect(this.currency.balanceOf(chal.playerId)).to.equal(190);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
      expect(duels(this)).to.have.length(0);
      expect(gate(this, 'wager_slot', chal.playerId)).to.equal(undefined);
      expect(gate(this, 'wager_slot', this.pog.playerId)).to.equal(undefined);
      expect(this.client.pmsTo(chal.gameId)).to.deep.equal(['You beat Me. You win 190 test coin (house cut 10 test coin).']);
      expect(this.pms()).to.deep.equal(['Chal won the wager duel. You lost 100 test coin.']);
      expect(broadcasts(this)).to.deep.equal(['Chal killed Me and wins the 190 test coin wager duel!']);

      // 7D2D also writes the log line: no second payout.
      const r2 = await this.runHook('on-kill-log', { withPlayer: false, eventData: { msg: "GMSG: Player 'Me' killed by 'Chal'" } });
      expect(r2.success, JSON.stringify(r2.logs)).to.be.true;
      expect(this.currency.balanceOf(chal.playerId)).to.equal(190);
    },
  }),

  createModuleTest({
    ...base,
    name: 'parallel death event and log line pay exactly once',
    currency: 0,
    userConfig: { houseCutPercent: 0 },
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, ARMED);
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      await Promise.all([
        this.runHook('on-player-death', deathOf(this.pog.gameId, chal.gameId)),
        this.runHook('on-kill-log', { withPlayer: false, eventData: { msg: "GMSG: Player 'Me' killed by 'Chal'" } }),
        this.runCronJob('wager-tick'),
      ]);
      expect(this.currency.balanceOf(chal.playerId)).to.equal(200);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'the log line alone (7 Days to Die) settles the duel',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, ARMED);
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      const r = await this.runHook('on-kill-log', { withPlayer: false, eventData: { msg: "GMSG: Player 'Chal' killed by 'Me'" } });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(190);
      expect(this.currency.balanceOf(chal.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a kill by someone outside the duel changes nothing',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true }, { name: 'Stranger', online: true }],
    setup: function () {
      seedDuel(this, ARMED);
    },
    test: async function () {
      const r = await this.runHook('on-player-death', deathOf(this.pog.gameId, this.otherPlayers[1].pog.gameId));
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(duels(this)).to.have.length(1);
      expect(this.currency.balanceOf(this.otherPlayers[1].pog.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a PvE death (no attacker) changes nothing',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true }],
    setup: function () {
      seedDuel(this, ARMED);
    },
    test: async function () {
      const r = await this.runHook('on-player-death', { eventData: { player: { gameId: this.pog.gameId } } });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(duels(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a kill while the duel is not armed yet is ignored',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, { ...ARMED, armed: false, held: { challenger: true, target: false } });
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      await this.runHook('on-player-death', deathOf(this.pog.gameId, chal.gameId));
      expect(this.currency.balanceOf(chal.playerId)).to.equal(0);
      expect(duels(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a kill after the fight window pays nothing; the tick refunds',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, { ...ARMED, fightEndsAt: iso(-1 * MIN) });
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      await this.runHook('on-player-death', deathOf(this.pog.gameId, chal.gameId));
      expect(this.currency.balanceOf(chal.playerId)).to.equal(0);
      await this.runCronJob('wager-tick');
      expect(this.currency.balanceOf(chal.playerId)).to.equal(100);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(100);
    },
  }),

  createModuleTest({
    ...base,
    name: 'an already settled duel (settle gate taken) never pays again',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, ARMED);
      seed(this, 'wager_settle:d1', '1', undefined, iso(60 * MIN));
    },
    test: async function () {
      await this.runHook('on-player-death', deathOf(this.pog.gameId, this.otherPlayers[0].pog.gameId));
      expect(this.currency.balanceOf(this.otherPlayers[0].pog.playerId)).to.equal(0);
      // The leftover record is removed, so the tick cannot refund it once the settle gate expires.
      expect(duels(this)).to.have.length(0);
      await this.runCronJob('wager-tick');
      expect(this.currency.balanceOf(this.otherPlayers[0].pog.playerId)).to.equal(0);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
    },
  }),

  // ---------------- tick ----------------
  createModuleTest({
    ...base,
    name: 'the tick refunds both stakes when the fight window ran out',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, { ...ARMED, fightEndsAt: iso(-1 * MIN) });
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      const r = await this.runCronJob('wager-tick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(chal.playerId)).to.equal(100);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(100);
      expect(duels(this)).to.have.length(0);
      expect(this.pms()).to.deep.equal(['Time is up: no kill in the wager duel between Chal and Me. Your 100 test coin is refunded.']);
      await this.runCronJob('wager-tick');
      expect(this.currency.balanceOf(chal.playerId)).to.equal(100);
    },
  }),

  createModuleTest({
    ...base,
    name: 'the tick refunds only the held stake of a half-armed duel',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, { status: 'active', armed: false, fightEndsAt: iso(-1 * MIN), held: { challenger: true, target: false } });
    },
    test: async function () {
      await this.runCronJob('wager-tick');
      expect(this.currency.balanceOf(this.otherPlayers[0].pog.playerId)).to.equal(100);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'the tick expires an unanswered challenge',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true }],
    setup: function () {
      seedDuel(this, { acceptBy: iso(-1000) });
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      await this.runCronJob('wager-tick');
      expect(duels(this)).to.have.length(0);
      expect(gate(this, 'wager_slot', chal.playerId)).to.equal(undefined);
      expect(gate(this, 'wager_incoming', this.pog.playerId)).to.equal(undefined);
      expect(this.client.pmsTo(chal.gameId)).to.deep.equal(['Me did not accept your wager duel in time. No money was taken.']);
    },
  }),

  createModuleTest({
    ...base,
    name: 'the tick leaves a running duel alone',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true }],
    setup: function () {
      seedDuel(this, ARMED);
    },
    test: async function () {
      await this.runCronJob('wager-tick');
      expect(duels(this)).to.have.length(1);
    },
  }),

  // ---------------- disconnect ----------------
  createModuleTest({
    ...base,
    name: 'leaving mid-duel refunds both by default',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, ARMED);
    },
    test: async function () {
      const r = await this.runHook('on-disconnect', { eventData: {} });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.otherPlayers[0].pog.playerId)).to.equal(100);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(100);
      expect(duels(this)).to.have.length(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'leaving mid-duel forfeits when configured',
    userConfig: { onDisconnect: 'forfeit', houseCutPercent: 10 },
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, ARMED);
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      await this.runHook('on-disconnect', { eventData: {} });
      expect(this.currency.balanceOf(chal.playerId)).to.equal(180);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
      expect(this.client.pmsTo(chal.gameId)).to.deep.equal(['Me left the server and forfeits. You win 180 test coin (house cut 20 test coin).']);
    },
  }),

  createModuleTest({
    ...base,
    name: 'leaving with a pending challenge closes it',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true }],
    setup: function () {
      seedDuel(this);
    },
    test: async function () {
      await this.runHook('on-disconnect', { eventData: {} });
      expect(duels(this)).to.have.length(0);
      expect(this.client.pmsTo(this.otherPlayers[0].pog.gameId)).to.deep.equal(['Me left the server. The wager duel challenge is off.']);
    },
  }),

  // ---------------- decline / cancel / wagers ----------------
  createModuleTest({
    ...base,
    name: 'decline closes the challenge and tells the challenger',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true }],
    setup: function () {
      seedDuel(this);
    },
    test: async function () {
      const r = await this.runCommand('decline-wager');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(duels(this)).to.have.length(0);
      expect(gate(this, 'wager_slot', this.otherPlayers[0].pog.playerId)).to.equal(undefined);
      expect(this.pms()).to.deep.equal(['You declined the wager duel from Chal.']);
      expect(this.client.pmsTo(this.otherPlayers[0].pog.gameId)).to.deep.equal(['Me declined your wager duel. No money was taken.']);
    },
  }),

  createModuleTest({
    ...base,
    name: 'decline racing an accept: only one wins',
    currency: 300,
    otherPlayers: [{ name: 'Chal', online: true, currency: 300 }],
    setup: function () {
      seedDuel(this);
    },
    test: async function () {
      const [a, d] = await Promise.all([this.runCommand('accept-wager'), this.runCommand('decline-wager')]);
      expect([a.success, d.success].filter(Boolean)).to.have.length(1);
      const chal = this.otherPlayers[0].pog.playerId;
      const total = this.currency.balanceOf(chal) + this.currency.balanceOf(this.pog.playerId);
      const held = duels(this).length ? 200 : 0;
      expect(total + held).to.equal(600);
    },
  }),

  createModuleTest({
    ...base,
    name: 'cancel withdraws my own pending challenge',
    userConfig: { cooldownMinutes: 0 },
    currency: 500,
    otherPlayers: [{ name: 'Foe', online: true }],
    test: async function () {
      await this.runCommand('wager', { target: this.otherPlayers[0].pog, amount: 100 });
      const r = await this.runCommand('cancel-wager');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(duels(this)).to.have.length(0);
      expect(gate(this, 'wager_slot', this.pog.playerId)).to.equal(undefined);
      expect(gate(this, 'wager_incoming', this.otherPlayers[0].pog.playerId)).to.equal(undefined);
      // and a new challenge works again
      const again = await this.runCommand('wager', { target: this.otherPlayers[0].pog, amount: 100 });
      expect(again.success, JSON.stringify(again.logs)).to.be.true;
    },
  }),

  createModuleTest({
    ...base,
    name: 'wagers shows the running duel',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true }],
    setup: function () {
      seedDuel(this, ARMED);
    },
    test: async function () {
      const r = await this.runCommand('wagers');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal(['Duel vs Chal: stake 100 test coin each, winner gets 190 test coin. 5m left to fight.']);
    },
  }),

  createModuleTest({
    ...base,
    name: 'wagers with nothing open explains how to start',
    currency: 0,
    test: async function () {
      await this.runCommand('wagers');
      expect(this.pms()).to.deep.equal(['You have no wager duel. Challenge someone with /wager <player> <amount>.']);
    },
  }),

  // ---------------- full flow ----------------
  createModuleTest({
    ...base,
    name: 'the stored challenge carries what accept needs; the challenger cannot accept it',
    currency: 1000,
    otherPlayers: [{ name: 'Foe', online: true, currency: 1000 }],
    test: async function () {
      const foe = this.otherPlayers[0].pog;
      // Foe challenges me: build the record via the real command path is not possible (acting player is fixed),
      // so I challenge Foe, then check the stored record matches what accept-wager expects for the other side.
      const w = await this.runCommand('wager', { target: foe, amount: 250 });
      expect(w.success, JSON.stringify(w.logs)).to.be.true;
      const [d] = duels(this);
      expect(d).to.include({ challengerName: 'Me', targetName: 'Foe', targetGameId: foe.gameId, challengerGameId: this.pog.gameId });
      // My own accept finds nothing: the challenge is for Foe.
      const a = await this.runCommand('accept-wager');
      expect(this.userError(a)).to.equal('Nobody has challenged you to a wager duel right now.');
    },
  }),

  // ---------------- review fixes ----------------
  ...[
    ['the default pattern', {}],
    ['an old unanchored pattern', { killLogPattern: "GMSG: Player '(?<victim>.+)' killed by '(?<killer>.+)'" }],
  ].map(([what, userConfig]) =>
    createModuleTest({
      ...base,
      name: `a kill message typed in chat never pays (${what})`,
      currency: 0,
      userConfig: userConfig as Record<string, unknown>,
      otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
      setup: function () {
        seedDuel(this, ARMED);
      },
      test: async function () {
        const chal = this.otherPlayers[0].pog;
        const msg = `Chat (from 'Steam_1', entity id '171', to 'Global'): 'Chal': GMSG: Player 'Me' killed by 'Chal'`;
        const r = await this.runHook('on-kill-log', { withPlayer: false, eventData: { msg } });
        expect(r.success, JSON.stringify(r.logs)).to.be.true;
        expect(this.currency.balanceOf(chal.playerId)).to.equal(0);
        expect(duels(this)).to.have.length(1);
      },
    }),
  ),

  createModuleTest({
    ...base,
    name: 'the default pattern does not match a kill message inside another line',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, ARMED);
    },
    test: async function () {
      const msg = `Some mod says: GMSG: Player 'Me' killed by 'Chal'`;
      await this.runHook('on-kill-log', { withPlayer: false, eventData: { msg } });
      expect(this.currency.balanceOf(this.otherPlayers[0].pog.playerId)).to.equal(0);
      expect(duels(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a full log line with timestamp and names with spaces and regex characters settles the duel',
    currency: 0,
    player: { name: 'Me (the) [best].*' },
    otherPlayers: [{ name: "Big Chal $1 +?", online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, ARMED);
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      const msg = `2026-12-04T12:00:00 1234.567 INF GMSG: Player 'Big Chal $1 +?' killed by 'Me (the) [best].*'`;
      const r = await this.runHook('on-kill-log', { withPlayer: false, eventData: { msg } });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(190);
      expect(this.currency.balanceOf(chal.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a log kill finds the duelist even when another player has the same name',
    currency: 0,
    otherPlayers: [
      { name: 'Chal', online: true, currency: 0 },
      { name: 'Chal', online: true, currency: 0 },
    ],
    setup: function () {
      seedDuel(this, ARMED, 1);
    },
    test: async function () {
      const [other, duelist] = this.otherPlayers.map((o) => o.pog);
      const r = await this.runHook('on-kill-log', { withPlayer: false, eventData: { msg: "GMSG: Player 'Me' killed by 'Chal'" } });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(duelist.playerId)).to.equal(190);
      expect(this.currency.balanceOf(other.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a kill a few seconds after the window (hook delay) still pays the killer',
    currency: 0,
    otherPlayers: [{ name: 'Chal', online: true, currency: 0 }],
    setup: function () {
      seedDuel(this, { ...ARMED, fightEndsAt: iso(-10000) });
    },
    test: async function () {
      await this.runCronJob('wager-tick'); // inside the grace: no refund yet
      expect(duels(this)).to.have.length(1);
      await this.runHook('on-player-death', deathOf(this.pog.gameId, this.otherPlayers[0].pog.gameId));
      expect(this.currency.balanceOf(this.otherPlayers[0].pog.playerId)).to.equal(190);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'a deduct that errors but took the money counts as held and is refunded',
    currency: 40,
    otherPlayers: [{ name: 'Chal', online: true, currency: 300 }],
    setup: function () {
      seedDuel(this);
      // The first deduct commits (through the fake's own behaviour) and then fails like a timeout.
      const deduct = this.client.stubs.playerOnGameserver.playerOnGameServerControllerDeductCurrency!;
      deduct.onFirstCall().callsFake(async (...args: Parameters<typeof deduct>) => {
        await deduct(...args);
        throw new Error('socket hang up');
      });
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      const r = await this.runCommand('accept-wager');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      // The target (40) cannot pay; the challenger's "failed" deduct is refunded, not lost.
      expect(this.currency.balanceOf(chal.playerId)).to.equal(300);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(40);
      expect(duels(this)).to.have.length(0);
    },
  }),

  createModuleTest({
    ...base,
    name: 'saving the duel after taking the challenger stake fails: the stake is refunded at once',
    currency: 300,
    otherPlayers: [{ name: 'Chal', online: true, currency: 300 }],
    setup: function () {
      seedDuel(this);
      this.client.stubs.variable.variableControllerUpdate?.onSecondCall().rejects(new Error('db down'));
    },
    test: async function () {
      const chal = this.otherPlayers[0].pog;
      await this.runCommand('accept-wager');
      expect(this.currency.balanceOf(chal.playerId)).to.equal(300);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(300);
      expect(duels(this)).to.have.length(0);
      expect(gate(this, 'wager_slot', chal.playerId)).to.equal(undefined);
      expect(gate(this, 'wager_slot', this.pog.playerId)).to.equal(undefined);
      // Nothing left for the tick to refund a second time.
      await this.runCronJob('wager-tick');
      expect(this.currency.balanceOf(chal.playerId)).to.equal(300);
    },
  }),

  createModuleTest({
    ...base,
    name: 'saving the first accept step fails: nothing taken and my slot is released',
    currency: 300,
    otherPlayers: [{ name: 'Chal', online: true, currency: 300 }],
    setup: function () {
      seedDuel(this);
      this.client.stubs.variable.variableControllerUpdate?.onFirstCall().rejects(new Error('db down'));
    },
    test: async function () {
      const r = await this.runCommand('accept-wager');
      expect(r.success).to.be.false;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(300);
      expect(this.currency.balanceOf(this.otherPlayers[0].pog.playerId)).to.equal(300);
      expect(gate(this, 'wager_slot', this.pog.playerId)).to.equal(undefined);
    },
  }),

  ...(['refund', 'forfeit'] as const).map((mode) =>
    createModuleTest({
      ...base,
      name: `a challenger who left while the duel was being set up: ${mode}`,
      currency: 300,
      userConfig: { onDisconnect: mode, houseCutPercent: 0 },
      otherPlayers: [{ name: 'Chal', online: false, currency: 300 }],
      setup: function () {
        seedDuel(this);
      },
      test: async function () {
        const chal = this.otherPlayers[0].pog;
        const r = await this.runCommand('accept-wager');
        expect(r.success, JSON.stringify(r.logs)).to.be.true;
        expect(duels(this)).to.have.length(0);
        if (mode === 'refund') {
          expect(this.currency.balanceOf(chal.playerId)).to.equal(300);
          expect(this.currency.balanceOf(this.pog.playerId)).to.equal(300);
        } else {
          expect(this.currency.balanceOf(chal.playerId)).to.equal(200);
          expect(this.currency.balanceOf(this.pog.playerId)).to.equal(400);
        }
      },
    }),
  ),

  createModuleTest({
    ...base,
    name: 'a target without the permission cannot be challenged',
    currency: 500,
    otherPlayers: [{ name: 'Foe', online: true, permissions: [] }],
    test: async function () {
      const r = await this.runCommand('wager', { target: this.otherPlayers[0].pog, amount: 100 });
      expect(this.userError(r)).to.equal('Foe cannot take part in wager duels.');
      expect(this.variables.all).to.have.length(0);
    },
  }),
];

describe('wager-duels suite (module-VM)', () => {
  for (const t of tests) t.run();
});
