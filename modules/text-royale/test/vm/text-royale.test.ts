import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const NOW = new Date('2026-12-04T12:00:00.000Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60000).toISOString();
const STATE_KEY = 'royale_state';
const LOCK_KEY = 'royale_lock';

const PLAY = [{ permission: 'ROYALE_PLAY' }, { permission: 'ROYALE_HOST' }];
const ADMIN = [...PLAY, { permission: 'ROYALE_MANAGE' }];
const OTHERS = [
  { name: 'Bob', currency: 1000, permissions: PLAY },
  { name: 'Carol', currency: 1000, permissions: PLAY },
  { name: 'Dave', currency: 1000, permissions: PLAY },
  { name: 'Eve', currency: 1000, permissions: PLAY },
];
const BASE = {
  module: MODULE,
  now: NOW,
  currency: 1000,
  player: { name: 'Alice' },
  otherPlayers: OTHERS,
  permissions: PLAY as any,
  settings: { commandPrefix: '/', currencyName: 'coins', economyEnabled: 'true' },
};

type T = any;
function actAs(t: T, who: { player: any; pog: any }) {
  t.alice ??= { player: t.context.player, pog: t.context.pog };
  t.context.player = who.player;
  t.context.pog = who.pog;
}
const alice = (t: T) => t.alice ?? { player: t.player, pog: t.pog };
const bob = (t: T) => t.otherPlayers[0];
const carol = (t: T) => t.otherPlayers[1];
const dave = (t: T) => t.otherPlayers[2];
const eve = (t: T) => t.otherPlayers[3];
const everyone = (t: T) => [alice(t), bob(t), carol(t), dave(t), eve(t)];
const balance = (t: T, who: any) => t.currency.balanceOf(who.player.id);
const total = (t: T) => everyone(t).reduce((s: number, w: any) => s + balance(t, w), 0);
const broadcasts = (t: T) => t.messages.filter((m: any) => m.recipientGameId === undefined).map((m: any) => m.message);
const rows = (t: T, key: string) => t.variables.all.filter((r: any) => r.key === key);
const stateOf = (t: T) => {
  const r = rows(t, STATE_KEY)[0];
  return r ? JSON.parse(r.value) : null;
};
function patchState(t: T, patch: Record<string, unknown>) {
  const r = rows(t, STATE_KEY)[0];
  t.variables.update(r.id, { value: JSON.stringify({ ...JSON.parse(r.value), ...patch }) });
}

async function run(t: T, who: any, name: string, line: string) {
  actAs(t, who);
  return t.runCommand(name, {}, { chatMessage: line });
}
async function ok(t: T, who: any, name: string, line: string) {
  const r = await run(t, who, name, line);
  expect(r.success, `${line}: ${t.userError(r) ?? JSON.stringify(r.logs)}`).to.be.true;
  return r;
}
async function fails(t: T, who: any, name: string, line: string, msg: string) {
  const r = await run(t, who, name, line);
  expect(r.success, line).to.be.false;
  expect(t.userError(r), line).to.equal(msg);
}
async function tick(t: T) {
  const r = await t.runCronJob('royale-tick');
  expect(r.success, JSON.stringify(r.logs)).to.be.true;
  return r;
}
/** Lets the lobby time run out. */
const closeLobbyTime = (t: T) => patchState(t, { closesAt: ago(1) });
/** Lets a minute pass between fight ticks (the VM clock is frozen). */
const nextMinute = (t: T) => patchState(t, { lastTickAt: ago(1) });

async function lobbyWith(t: T, fighters: any[]) {
  await ok(t, fighters[0], 'royale', '/royale');
  for (const f of fighters.slice(1)) await ok(t, f, 'royalejoin', '/royalejoin');
}

async function fightToTheEnd(t: T) {
  closeLobbyTime(t);
  await tick(t);
  expect(stateOf(t).status).to.equal('running');
  for (let i = 0; i < 40 && stateOf(t).status === 'running'; i++) {
    nextMinute(t);
    await tick(t);
  }
  expect(stateOf(t).status).to.equal('done');
}

function noLineBreaks(t: T) {
  for (const m of t.messages) expect(m.message, m.message).to.not.match(/[\r\n]/);
}

/** GetOne reads the live ledger, so balance checks see what the fakes below did. */
function liveBalances(t: T) {
  t.client.stubs.playerOnGameserver.playerOnGameServerControllerGetOne!.callsFake(async (_gs: string, playerId: string) => ({
    data: { data: { playerId, currency: t.currency.balanceOf(playerId) } },
  }));
}
/** Settles a 3-player round (fee 50) with Bob as the winner: prize 135. */
async function settleWithBob(t: T) {
  await lobbyWith(t, [alice(t), bob(t), carol(t)]);
  closeLobbyTime(t);
  await tick(t);
  patchState(t, { alive: [bob(t).player.id], lastTickAt: ago(1) });
}

describe('text-royale', () => {
  createModuleTest({
    ...BASE,
    name: 'royale opens a lobby, takes the fee once, announces it; a second royale only shows the status',
    test: async function () {
      await ok(this, alice(this), 'royale', '/royale');
      const s = stateOf(this);
      expect(s.status).to.equal('lobby');
      expect(s.fee).to.equal(50);
      expect(s.players.map((p: any) => p.name)).to.deep.equal(['Alice']);
      expect(balance(this, alice(this))).to.equal(950);
      expect(broadcasts(this)[0]).to.equal('Alice opened a Text Royale! Entry: 50 coins. Type /royalejoin in the next 3 min (need 3 players).');
      expect(broadcasts(this)[1]).to.contain('/royalebet <player> <amount>');

      await ok(this, bob(this), 'royale', '/royale');
      expect(balance(this, bob(this))).to.equal(1000);
      expect(stateOf(this).players).to.have.length(1);
      expect(this.client.pmsTo(bob(this).pog.gameId)[0]).to.match(/^Text Royale lobby: 1 joined \(Alice\)/);
      expect(rows(this, LOCK_KEY)).to.have.length(0);
      noLineBreaks(this);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'join pays once; double join, broke player and no lobby are refused without taking money',
    otherPlayers: [...OTHERS.slice(0, 3), { name: 'Eve', currency: 10, permissions: PLAY }],
    test: async function () {
      await fails(this, bob(this), 'royalejoin', '/royalejoin', 'There is no Text Royale lobby open. Start one with /royale.');
      await ok(this, alice(this), 'royale', '/royale');
      await ok(this, bob(this), 'royalejoin', '/royalejoin');
      expect(balance(this, bob(this))).to.equal(950);
      await fails(this, bob(this), 'royalejoin', '/royalejoin', 'You already joined this Text Royale.');
      expect(balance(this, bob(this))).to.equal(950);
      await fails(this, eve(this), 'royalejoin', '/royalejoin', 'You need 50 coins to join.');
      expect(balance(this, eve(this))).to.equal(10);
      expect(stateOf(this).players.map((p: any) => p.name)).to.deep.equal(['Alice', 'Bob']);
      expect(broadcasts(this)).to.include('Bob joined Text Royale (2 fighters, pot 100 coins). Join with /royalejoin.');
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'parallel joins of the same player charge only once',
    test: async function () {
      await ok(this, alice(this), 'royale', '/royale');
      actAs(this, bob(this));
      const results = await Promise.all([1, 2, 3].map(() => this.runCommand('royalejoin', {}, { chatMessage: '/royalejoin' })));
      expect(results.filter((r: any) => r.success)).to.have.length(1);
      expect(balance(this, bob(this))).to.equal(950);
      expect(stateOf(this).players.filter((p: any) => p.name === 'Bob')).to.have.length(1);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'too few fighters: everybody (fighters and bettors) is refunded exactly once',
    test: async function () {
      const start = total(this);
      await lobbyWith(this, [alice(this), bob(this)]);
      await ok(this, carol(this), 'royalebet', '/royalebet Bob 100');
      expect(total(this)).to.equal(start - 200);
      closeLobbyTime(this);
      await Promise.all([this.runCronJob('royale-tick'), this.runCronJob('royale-tick')]);
      await tick(this);
      await tick(this);
      expect(stateOf(this).status).to.equal('cancelled');
      expect(total(this)).to.equal(start);
      expect(balance(this, alice(this))).to.equal(1000);
      expect(balance(this, carol(this))).to.equal(1000);
      expect(broadcasts(this)).to.include('Text Royale cancelled: only 2 players joined (need 3). Everybody gets their money back.');
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'full round: fight lines each minute, the winner gets pot minus cut once, money never created',
    userConfig: { entryFee: 7 },
    test: async function () {
      const start = total(this);
      await lobbyWith(this, [alice(this), bob(this), carol(this)]);
      await fightToTheEnd(this);
      const s = stateOf(this);
      // pot 21, 10% cut rounded up for the house: prize 18.
      expect(s.prize).to.equal(18);
      const winner = everyone(this).find((w: any) => w.player.id === s.winnerId);
      expect(balance(this, winner)).to.equal(1000 - 7 + 18);
      expect(total(this)).to.equal(start - 3);
      expect(broadcasts(this)).to.include(`${winner.player.name} is the last one standing and wins Text Royale! Prize: 18 coins.`);
      // More cron runs after the end never pay again.
      nextMinute(this);
      await tick(this);
      await tick(this);
      expect(total(this)).to.equal(start - 3);
      expect(rows(this, `royale_pay:${s.id}`)).to.have.length(1);
      const fightLines = broadcasts(this).filter((m: string) => !/Text Royale|joined|royalebet/.test(m));
      expect(fightLines.length).to.be.greaterThan(1);
      noLineBreaks(this);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'a tick prints at most maxEventsPerTick lines and never two ticks in the same minute',
    userConfig: { maxEventsPerTick: 2, reviveChancePercent: 0 },
    random: 0.99,
    test: async function () {
      await lobbyWith(this, everyone(this));
      closeLobbyTime(this);
      await tick(this);
      nextMinute(this);
      const before = this.messages.length;
      await Promise.all([this.runCronJob('royale-tick'), this.runCronJob('royale-tick')]);
      await tick(this);
      expect(this.messages.length - before).to.equal(2);
      expect(stateOf(this).alive).to.have.length(3);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'bets: fighters cannot bet, bettors cannot fight, winners split the pool after the cut',
    userConfig: { entryFee: 0, reviveChancePercent: 0 },
    test: async function () {
      await lobbyWith(this, [alice(this), bob(this), carol(this)]);
      await fails(this, bob(this), 'royalebet', '/royalebet Alice 50', 'Fighters cannot bet. Good luck in the arena!');
      await fails(this, dave(this), 'royalebet', '/royalebet Zed 50', '"Zed" is not in this Text Royale. Check /royale status.');
      await fails(this, dave(this), 'royalebet', '/royalebet Alice 5', 'Bets must be 10 to 1000 coins.');
      await fails(this, dave(this), 'royalebet', '/royalebet Alice', 'Usage: /royalebet <player> <amount>');
      // Back every fighter, so whoever wins has backers.
      await ok(this, dave(this), 'royalebet', '/royalebet al 100');
      await fails(this, dave(this), 'royalebet', '/royalebet Bob 100', 'You already placed a bet this round.');
      await fails(this, dave(this), 'royalejoin', '/royalejoin', 'You bet on this round, so you cannot fight in it.');
      await ok(this, eve(this), 'royalebet', '/royalebet Bob 30');
      actAs(this, alice(this));
      expect(stateOf(this).bets.map((b: any) => b.amount)).to.deep.equal([100, 30]);
      const start = total(this);
      await fightToTheEnd(this);
      const s = stateOf(this);
      const winnerName = s.players.find((p: any) => p.playerId === s.winnerId).name;
      // pool 130, net 117 after 10% cut
      if (winnerName === 'Alice') {
        expect(balance(this, dave(this))).to.equal(900 + 117);
        expect(balance(this, eve(this))).to.equal(970);
      } else if (winnerName === 'Bob') {
        expect(balance(this, eve(this))).to.equal(970 + 117);
        expect(balance(this, dave(this))).to.equal(900);
      } else {
        // Nobody backed Carol: both bets refunded in full.
        expect(balance(this, dave(this))).to.equal(1000);
        expect(balance(this, eve(this))).to.equal(1000);
      }
      expect(total(this)).to.be.at.most(start + 130);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'betting on the winner: parimutuel shares are rounded down and never exceed the pool',
    userConfig: { entryFee: 0, houseCutPercent: 10 },
    test: async function () {
      await lobbyWith(this, [alice(this), bob(this), carol(this)]);
      await ok(this, dave(this), 'royalebet', '/royalebet Alice 33');
      await ok(this, eve(this), 'royalebet', '/royalebet Alice 67');
      // Force the result: Alice is the last one standing.
      closeLobbyTime(this);
      await tick(this);
      patchState(this, { alive: [alice(this).player.id], lastTickAt: ago(1) });
      await tick(this);
      expect(stateOf(this).status).to.equal('done');
      // pool 100 -> 90 net: 33% = 29.7 -> 29, 67% = 60.3 -> 60
      expect(balance(this, dave(this))).to.equal(1000 - 33 + 29);
      expect(balance(this, eve(this))).to.equal(1000 - 67 + 60);
      expect(this.client.pmsTo(dave(this).pog.gameId)).to.include('Your Text Royale bet won! You get 29 coins (stake 33).');
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'a failed payout is retried next minute and paid exactly once',
    test: async function () {
      await lobbyWith(this, [alice(this), bob(this), carol(this)]);
      closeLobbyTime(this);
      await tick(this);
      const add = this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!;
      let fail = true;
      add.callsFake(async (_gs: string, playerId: string, body: any) => {
        if (fail) throw new Error('boom');
        this.currency.add(playerId, body.currency);
        return { data: { data: {} } } as any;
      });
      patchState(this, { alive: [bob(this).player.id], lastTickAt: ago(1) });
      await tick(this);
      expect(stateOf(this).status).to.equal('settling');
      expect(balance(this, bob(this))).to.equal(950);
      fail = false;
      await tick(this);
      await tick(this);
      expect(stateOf(this).status).to.equal('done');
      expect(balance(this, bob(this))).to.equal(950 + 135);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'admin cancel refunds a running round; admin start closes the lobby early',
    permissions: ADMIN as any,
    test: async function () {
      const start = total(this);
      await lobbyWith(this, [alice(this), bob(this), carol(this)]);
      await ok(this, dave(this), 'royalebet', '/royalebet Bob 40');
      await fails(this, bob(this), 'royale', '/royale cancel', 'Only admins can do that.');
      await ok(this, alice(this), 'royale', '/royale start');
      expect(stateOf(this).status).to.equal('running');
      await ok(this, alice(this), 'royale', '/royale cancel');
      expect(stateOf(this).status).to.equal('cancelled');
      expect(total(this)).to.equal(start);
      await fails(this, alice(this), 'royale', '/royale cancel', 'There is no Text Royale to cancel.');
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'permissions, cooldown and economy-off are clear errors',
    permissions: [],
    test: async function () {
      await fails(this, alice(this), 'royale', '/royale', 'You do not have permission to start a Text Royale.');
      this.variables.insert({ key: STATE_KEY, value: JSON.stringify({ status: 'done', finishedAt: ago(2), players: [], bets: [] }), gameServerId: this.gameServerId, moduleId: this.moduleId });
      await fails(this, bob(this), 'royale', '/royale', 'The next Text Royale can start in 8 min.');
      expect(balance(this, bob(this))).to.equal(1000);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'a free round with economy off still works',
    userConfig: { entryFee: 0, winnerBonus: 0 },
    settings: { commandPrefix: '/', currencyName: 'coins', economyEnabled: 'false' },
    test: async function () {
      await lobbyWith(this, [alice(this), bob(this), carol(this)]);
      await fails(this, dave(this), 'royalebet', '/royalebet Bob 20', 'The economy is off on this server, so betting is not possible.');
      await fightToTheEnd(this);
      expect(total(this)).to.equal(5000);
    },
  }).run();
  createModuleTest({
    ...BASE,
    name: 'money: a payout that timed out but went through is detected and never paid again',
    test: async function () {
      await settleWithBob(this);
      liveBalances(this);
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.callsFake(async (_gs: string, playerId: string, body: any) => {
        this.currency.add(playerId, body.currency);
        throw new Error('timeout');
      });
      for (let i = 0; i < 5; i++) await tick(this);
      expect(stateOf(this).status).to.equal('done');
      expect(balance(this, bob(this))).to.equal(950 + 135);
      expect(rows(this, `royale_pay:${stateOf(this).id}`)[0].value).to.equal('paid');
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'money: an unclear payout (balance unreadable) is never retried and is left for an admin',
    test: async function () {
      await settleWithBob(this);
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerGetOne!.callsFake(async () => {
        throw new Error('down');
      });
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.callsFake(async (_gs: string, playerId: string, body: any) => {
        this.currency.add(playerId, body.currency);
        throw new Error('timeout');
      });
      for (let i = 0; i < 20; i++) await tick(this);
      const s = stateOf(this);
      expect(s.status).to.equal('done');
      expect(balance(this, bob(this))).to.equal(950 + 135);
      expect(s.unpaid.map((p: any) => p.name)).to.deep.equal(['Bob']);
      expect(rows(this, `royale_unpaid:${s.id}`)).to.have.length(1);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'money: a pending marker of another run (lock expired) is never paid again, only checked',
    test: async function () {
      await settleWithBob(this);
      const roundId = stateOf(this).id;
      const marker = this.variables.insert({ key: `royale_pay:${roundId}`, value: 'pending', gameServerId: this.gameServerId, moduleId: this.moduleId, playerId: bob(this).player.id });
      await tick(this);
      await tick(this);
      expect(stateOf(this).status).to.equal('settling');
      expect(balance(this, bob(this))).to.equal(950);
      // The other run finishes: it paid and marked the payment.
      this.currency.add(bob(this).player.id, 135);
      this.variables.update(marker.id, { value: 'paid' });
      await tick(this);
      expect(stateOf(this).status).to.equal('done');
      expect(balance(this, bob(this))).to.equal(950 + 135);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'money: a deduct that timed out but took the money still joins, charged once',
    test: async function () {
      await ok(this, alice(this), 'royale', '/royale');
      liveBalances(this);
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerDeductCurrency!.callsFake(async (_gs: string, playerId: string, body: any) => {
        this.currency.deduct(playerId, body.currency);
        throw new Error('timeout');
      });
      await ok(this, bob(this), 'royalejoin', '/royalejoin');
      expect(balance(this, bob(this))).to.equal(950);
      expect(stateOf(this).players.map((p: any) => p.name)).to.deep.equal(['Alice', 'Bob']);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'money: a save that timed out but landed is not refunded, so a later cancel refunds once',
    permissions: ADMIN as any,
    test: async function () {
      const start = total(this);
      await ok(this, alice(this), 'royale', '/royale');
      const update = this.client.stubs.variable.variableControllerUpdate!;
      update.callsFake(async (id: string, body: any) => {
        this.variables.update(id, body);
        throw new Error('timeout');
      });
      await ok(this, bob(this), 'royalejoin', '/royalejoin');
      await ok(this, carol(this), 'royalebet', '/royalebet Alice 100');
      expect(balance(this, bob(this))).to.equal(950);
      expect(balance(this, carol(this))).to.equal(900);
      update.callsFake(async (id: string, body: any) => {
        this.variables.update(id, body);
        return { data: { data: {} } } as any;
      });
      await ok(this, alice(this), 'royale', '/royale cancel');
      expect(stateOf(this).status).to.equal('cancelled');
      expect(total(this)).to.equal(start);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'money: a failed save that did not land refunds the fee, and the player is not in the round',
    test: async function () {
      await ok(this, alice(this), 'royale', '/royale');
      this.client.stubs.variable.variableControllerUpdate!.callsFake(async () => {
        throw new Error('db down');
      });
      await fails(this, bob(this), 'royalejoin', '/royalejoin', 'Joining failed, your entry fee was refunded. Try again.');
      expect(balance(this, bob(this))).to.equal(1000);
      expect(stateOf(this).players).to.have.length(1);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'joins and bets after the lobby time are refused; no-limit bets are capped',
    userConfig: { maxBet: 0 },
    otherPlayers: [...OTHERS.slice(0, 3), { name: 'Eve', currency: 5e9, permissions: PLAY }],
    test: async function () {
      await lobbyWith(this, [alice(this), bob(this)]);
      await fails(this, eve(this), 'royalebet', '/royalebet Bob 2000000000', 'Bets must be 10 to 1000000000 coins.');
      closeLobbyTime(this);
      await fails(this, carol(this), 'royalejoin', '/royalejoin', 'The Text Royale lobby just closed.');
      await fails(this, dave(this), 'royalebet', '/royalebet Bob 50', 'The Text Royale lobby just closed, bets are closed.');
      expect(balance(this, carol(this))).to.equal(1000);
      expect(balance(this, dave(this))).to.equal(1000);
    },
  }).run();

  createModuleTest({
    ...BASE,
    name: 'game server offline at settlement: the round still closes, nobody is paid or messaged twice',
    test: async function () {
      await settleWithBob(this);
      this.client.stubs.gameserver.gameServerControllerSendMessage!.callsFake(async () => {
        throw new Error('server offline');
      });
      await tick(this);
      await tick(this);
      expect(stateOf(this).status).to.equal('done');
      expect(balance(this, bob(this))).to.equal(950 + 135);
    },
  }).run();
});
