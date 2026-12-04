import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, single, paginated, ok, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const NOW = new Date('2026-12-04T12:00:00.000Z');
const DAY = 86400000;
const ECON = { economyEnabled: 'true', currencyName: 'coins' };
const NO_ECON = { economyEnabled: 'false', currencyName: 'coins' };
const USE = [{ permission: 'MARRIAGE_USE' }];
const TP = [{ permission: 'MARRIAGE_TELEPORT' }];
const MANAGE = [{ permission: 'MARRIAGE_MANAGE' }];

const ME = { name: 'Alice', position: { x: 10, y: 20, z: 30 } };
const BOB = { name: 'Bob', gameId: 'g-bob', currency: 500, position: { x: 100, y: 64, z: -50 } };
const CAROL = { name: 'Carol', gameId: 'g-carol', currency: 500 };
const DAVE = { name: 'Dave', gameId: 'g-dave', currency: 500 };

type T = ModuleTest;
type Row = { key: string; value: string; playerId?: string | null; expiresAt?: string };

const rows = (t: T, key: string) => (t.variables.all as Row[]).filter((r) => r.key === key);
const marriageOf = (t: T, playerId: string) => {
  const r = rows(t, 'marriage_partner').find((x) => x.playerId === playerId);
  return r ? JSON.parse(r.value) : null;
};
const proposals = (t: T) => (t.variables.all as Row[]).filter((r) => r.key.startsWith('marriage_prop_'));
const broadcasts = (t: T) => t.messages.filter((m: any) => m.recipientGameId === undefined).map((m: any) => m.message);
const balance = (t: T, playerId: string) => t.currency.balanceOf(playerId);
const iso = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

function seedProposal(t: T, fromIndex: number, opts: { createdAt?: number; expiresIn?: number } = {}) {
  const from = t.otherPlayers[fromIndex]!;
  const expiresAt = iso(opts.expiresIn ?? 300000);
  t.variables.insert({
    key: `marriage_prop_${t.pog.playerId}`,
    value: JSON.stringify({
      proposerId: from.pog.playerId,
      proposerName: from.player.name,
      targetId: t.pog.playerId,
      targetName: t.player.name,
      createdAt: iso(opts.createdAt ?? -10000),
      expiresAt,
    }),
    expiresAt,
    playerId: from.pog.playerId,
    gameServerId: t.gameServerId,
    moduleId: t.moduleId,
  });
}

function seedSide(t: T, playerId: string, partnerId: string, partnerName: string, since: string) {
  t.variables.insert({
    key: 'marriage_partner',
    value: JSON.stringify({ partnerId, partnerName, since }),
    playerId,
    gameServerId: t.gameServerId,
    moduleId: t.moduleId,
  });
}

function seedMarriage(t: T, a: { id: string; name: string }, b: { id: string; name: string }, since = iso(-2 * DAY)) {
  seedSide(t, a.id, b.id, b.name, since);
  seedSide(t, b.id, a.id, a.name, since);
}

const me = (t: T) => ({ id: t.pog.playerId, name: t.player.name });
const other = (t: T, i: number) => ({ id: t.otherPlayers[i]!.pog.playerId, name: t.otherPlayers[i]!.player.name });

const tests = [
  // ---- marry --------------------------------------------------------------------------------
  createModuleTest({
    name: 'marry stores a proposal and tells both players',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    player: ME,
    currency: 200,
    otherPlayers: [BOB],
    test: async function () {
      const bob = this.otherPlayers[0]!;
      const r = await this.runCommand('marry', { target: bob.pog });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      const p = proposals(this);
      expect(p).to.have.length(1);
      expect(p[0]!.key).to.equal(`marriage_prop_${bob.pog.playerId}`);
      expect(p[0]!.playerId).to.equal(this.pog.playerId);
      expect(p[0]!.expiresAt).to.equal(iso(5 * 60000));
      expect(this.client.pmsTo('g-bob')).to.deep.equal([
        'Alice asks you to marry them!',
        'Type /acceptmarry Alice to say yes or /denymarry Alice to say no (expires in 5m).',
      ]);
      expect(this.pms()).to.deep.equal([
        'You proposed to Bob. The proposal expires in 5m. If they say yes, you pay the wedding fee of 100 coins.',
      ]);
      expect(balance(this, this.pog.playerId)).to.equal(200);

      const again = await this.runCommand('marry', { target: bob.pog });
      expect(this.userError(again)).to.equal('You already proposed to Bob. Wait for an answer or until it expires.');
    },
  }),

  createModuleTest({
    name: 'marry works with an empty config and the economy off (no fee text)',
    module: MODULE,
    now: NOW,
    settings: NO_ECON,
    permissions: USE,
    userConfig: {},
    otherPlayers: [BOB],
    test: async function () {
      const r = await this.runCommand('marry', { target: this.otherPlayers[0]!.pog });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal(['You proposed to Bob. The proposal expires in 5m.']);
    },
  }),

  createModuleTest({
    name: 'marry refuses: no permission, yourself, offline, married, too poor, reverse proposal',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    currency: 50,
    otherPlayers: [BOB, { ...CAROL, online: false }, DAVE],
    test: async function () {
      const [bob, carol, dave] = this.otherPlayers;
      expect(this.userError(await this.runCommand('marry', { target: this.pog }))).to.equal('You cannot marry yourself.');
      expect(this.userError(await this.runCommand('marry', { target: carol!.pog }))).to.equal(
        'Carol is not online. You can only propose to players who are online.',
      );
      expect(this.userError(await this.runCommand('marry', { target: bob!.pog }))).to.equal(
        'A wedding costs 100 coins and you have 50 coins.',
      );
      seedMarriage(this, other(this, 0), other(this, 1));
      expect(this.userError(await this.runCommand('marry', { target: bob!.pog }))).to.equal('Bob is already married.');
      seedProposal(this, 2);
      expect(this.userError(await this.runCommand('marry', { target: dave!.pog }))).to.equal(
        'Dave already proposed to you. Type /acceptmarry Dave to say yes.',
      );
      expect(proposals(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    name: 'marry needs MARRIAGE_USE',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: [],
    otherPlayers: [BOB],
    test: async function () {
      const r = await this.runCommand('marry', { target: this.otherPlayers[0]!.pog });
      expect(this.userError(r)).to.equal('You do not have permission to marry on this server.');
      expect(proposals(this)).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'a married player cannot propose',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    otherPlayers: [BOB, CAROL],
    setup: function () {
      seedMarriage(this, me(this), other(this, 1));
    },
    test: async function () {
      const r = await this.runCommand('marry', { target: this.otherPlayers[0]!.pog });
      expect(this.userError(r)).to.equal('You are already married to Carol.');
    },
  }),

  // ---- accept / deny ------------------------------------------------------------------------
  createModuleTest({
    name: 'acceptmarry marries both, charges the proposer once and announces',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    player: ME,
    currency: 0,
    otherPlayers: [BOB],
    setup: function () {
      seedProposal(this, 0);
    },
    test: async function () {
      const bob = this.otherPlayers[0]!;
      const r = await this.runCommand('acceptmarry');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(marriageOf(this, this.pog.playerId)).to.deep.equal({ partnerId: bob.pog.playerId, partnerName: 'Bob', since: NOW.toISOString() });
      expect(marriageOf(this, bob.pog.playerId)).to.deep.equal({ partnerId: this.pog.playerId, partnerName: 'Alice', since: NOW.toISOString() });
      expect(balance(this, bob.pog.playerId)).to.equal(400);
      expect(proposals(this)).to.have.length(0);
      expect(rows(this, 'marriage_busy')).to.have.length(0);
      expect(this.pms()).to.deep.equal(['You are now married to Bob! Type /partner to see your marriage.']);
      expect(this.client.pmsTo('g-bob')).to.deep.equal(['Alice said yes! You are now married. You paid the wedding fee of 100 coins.']);
      expect(broadcasts(this)).to.deep.equal(['Wedding bells! Bob and Alice are now married. Congratulations!']);
    },
  }),

  createModuleTest({
    name: 'two proposals accepted at the same time: exactly one wedding, one fee',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    otherPlayers: [BOB, CAROL],
    setup: function () {
      seedProposal(this, 0);
      seedProposal(this, 1);
    },
    test: async function () {
      const results = await Promise.all([this.runCommand('acceptmarry', { player: 'Bob' }), this.runCommand('acceptmarry', { player: 'Carol' })]);
      expect(results.filter((r) => r.success)).to.have.length(1);
      expect(rows(this, 'marriage_partner')).to.have.length(2);
      const total = balance(this, this.otherPlayers[0]!.pog.playerId) + balance(this, this.otherPlayers[1]!.pog.playerId);
      expect(total).to.equal(900);
      expect(rows(this, 'marriage_busy')).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'the same proposal accepted twice at once marries and charges once',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    otherPlayers: [BOB],
    setup: function () {
      seedProposal(this, 0);
    },
    test: async function () {
      const results = await Promise.all([this.runCommand('acceptmarry'), this.runCommand('acceptmarry'), this.runCommand('acceptmarry')]);
      expect(results.filter((r) => r.success)).to.have.length(1);
      expect(rows(this, 'marriage_partner')).to.have.length(2);
      expect(balance(this, this.otherPlayers[0]!.pog.playerId)).to.equal(400);
      expect(broadcasts(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    name: 'acceptmarry when the proposer can no longer pay: no wedding, both told',
    module: MODULE,
    now: NOW,
    player: ME,
    settings: ECON,
    permissions: USE,
    otherPlayers: [{ ...BOB, currency: 30 }],
    setup: function () {
      seedProposal(this, 0);
    },
    test: async function () {
      const r = await this.runCommand('acceptmarry');
      expect(this.userError(r)).to.equal('Bob cannot pay the wedding fee of 100 coins. Ask them to propose again.');
      expect(rows(this, 'marriage_partner')).to.have.length(0);
      expect(balance(this, this.otherPlayers[0]!.pog.playerId)).to.equal(30);
      expect(this.client.pmsTo('g-bob')).to.deep.equal(['Alice said yes, but you cannot pay the wedding fee of 100 coins.']);
      expect(rows(this, 'marriage_busy')).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'acceptmarry refunds the fee when the wedding cannot be saved',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    player: ME,
    otherPlayers: [BOB, CAROL],
    setup: function () {
      seedProposal(this, 0);
      // The second marriage row fails to save: the first is removed again and the fee refunded.
      const store = this.variables;
      let calls = 0;
      this.client.stubs.variable.variableControllerCreate!.callsFake(async (input: any) => {
        if (input?.key === 'marriage_partner' && ++calls === 2) throw new Error('database down');
        return single(store.create(input, NOW));
      });
    },
    test: async function () {
      const r = await this.runCommand('acceptmarry');
      expect(this.userError(r)).to.equal('The wedding could not be saved. Nobody was charged.');
      expect(rows(this, 'marriage_partner')).to.have.length(0);
      expect(balance(this, this.otherPlayers[0]!.pog.playerId)).to.equal(500);
    },
  }),

  createModuleTest({
    name: 'acceptmarry with several proposals asks for a name; expired ones are ignored',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    otherPlayers: [BOB, CAROL, DAVE],
    setup: function () {
      seedProposal(this, 0, { createdAt: -20000 });
      seedProposal(this, 1, { createdAt: -10000 });
      seedProposal(this, 2, { expiresIn: -1000 });
    },
    test: async function () {
      const r = await this.runCommand('acceptmarry');
      expect(this.userError(r)).to.equal('Several players proposed to you: Bob, Carol. Type /acceptmarry <name>.');
      const d = await this.runCommand('acceptmarry', { player: 'dave' });
      expect(this.userError(d)).to.equal('You have no proposal from "dave".');
      const c = await this.runCommand('acceptmarry', { player: 'car' });
      expect(c.success, JSON.stringify(c.logs)).to.be.true;
      expect(marriageOf(this, this.pog.playerId).partnerName).to.equal('Carol');
      // The wedding voided Bob's proposal: one partner at a time.
      const b = await this.runCommand('acceptmarry', { player: 'Bob' });
      expect(this.userError(b)).to.equal('Nobody has proposed to you.');
      expect(rows(this, 'marriage_partner')).to.have.length(2);
    },
  }),

  createModuleTest({
    name: 'acceptmarry with no proposals',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    test: async function () {
      expect(this.userError(await this.runCommand('acceptmarry'))).to.equal('Nobody has proposed to you.');
    },
  }),

  createModuleTest({
    name: 'denymarry removes the proposal and tells the proposer',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: [],
    player: ME,
    otherPlayers: [BOB],
    setup: function () {
      seedProposal(this, 0);
    },
    test: async function () {
      const r = await this.runCommand('denymarry');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(proposals(this)).to.have.length(0);
      expect(this.pms()).to.deep.equal(['You said no to Bob.']);
      expect(this.client.pmsTo('g-bob')).to.deep.equal(['Alice said no to your proposal.']);
    },
  }),

  // ---- partner ------------------------------------------------------------------------------
  createModuleTest({
    name: 'partner shows the partner, days, online status and next anniversary',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: [],
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0), iso(-3 * DAY - 3600000));
    },
    test: async function () {
      const r = await this.runCommand('partner');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'You are married to Bob since 2026-12-01 (3 days).',
        'Bob is online. Next anniversary: day 7, on 2026-12-08.',
      ]);
    },
  }),

  createModuleTest({
    name: 'partner when single lists open proposals',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: [],
    otherPlayers: [BOB],
    test: async function () {
      await this.runCommand('partner');
      seedProposal(this, 0);
      await this.runCommand('partner');
      expect(this.pms()).to.deep.equal([
        'You are not married. Propose with /marry <player>.',
        'You are not married. Open proposals from: Bob. Type /acceptmarry <name> or /denymarry <name>.',
      ]);
    },
  }),

  // ---- partnergift --------------------------------------------------------------------------
  createModuleTest({
    name: 'partnergift moves currency to the partner, with the fee burned',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    player: ME,
    currency: 300,
    userConfig: { giftFeePercent: 10 },
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0));
    },
    test: async function () {
      const r = await this.runCommand('partnergift', { amount: 105 });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(balance(this, this.pog.playerId)).to.equal(300 - 105 - 11);
      expect(balance(this, this.otherPlayers[0]!.pog.playerId)).to.equal(605);
      expect(this.pms()).to.deep.equal(['You sent 105 coins to Bob plus a fee of 11 coins.']);
      expect(this.client.pmsTo('g-bob')).to.deep.equal(['Alice sent you a gift of 105 coins.']);
    },
  }),

  createModuleTest({
    name: 'partnergift refuses bad amounts, limits, too little money, singles and economy off',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    currency: 100,
    userConfig: { giftMin: 5, giftMax: 1000 },
    otherPlayers: [BOB],
    test: async function () {
      expect(this.userError(await this.runCommand('partnergift', { amount: 10 }))).to.equal('You are not married. Propose with /marry <player>.');
      seedMarriage(this, me(this), other(this, 0));
      const usage = 'Usage: /partnergift <amount>, a whole number from 5 coins to 1,000 coins.';
      for (const amount of [0, -50, 2.5, Number.NaN, 1e300]) {
        expect(this.userError(await this.runCommand('partnergift', { amount })), String(amount)).to.equal(usage);
      }
      expect(this.userError(await this.runCommand('partnergift', { amount: 4 }))).to.equal('The smallest gift is 5 coins.');
      expect(this.userError(await this.runCommand('partnergift', { amount: 1001 }))).to.equal('The largest gift is 1,000 coins.');
      expect(this.userError(await this.runCommand('partnergift', { amount: 101 }))).to.equal('That gift costs 101 coins, and you have 100 coins.');
      expect(balance(this, this.pog.playerId)).to.equal(100);
      expect(balance(this, this.otherPlayers[0]!.pog.playerId)).to.equal(500);
    },
  }),

  createModuleTest({
    name: 'partnergift with the economy off',
    module: MODULE,
    now: NOW,
    settings: NO_ECON,
    permissions: USE,
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0));
    },
    test: async function () {
      expect(this.userError(await this.runCommand('partnergift', { amount: 10 }))).to.equal(
        'The economy is turned off on this server, so there is nothing to gift.',
      );
    },
  }),

  createModuleTest({
    name: 'parallel gifts never overdraw the sender; fees of failed gifts come back',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    currency: 120,
    userConfig: { giftFeePercent: 10 },
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0));
    },
    test: async function () {
      const results = await Promise.all([1, 2, 3].map(() => this.runCommand('partnergift', { amount: 100 })));
      const ok = results.filter((r) => r.success).length;
      expect(ok).to.equal(1);
      expect(balance(this, this.pog.playerId)).to.equal(10);
      expect(balance(this, this.otherPlayers[0]!.pog.playerId)).to.equal(600);
    },
  }),

  // ---- partnertp ----------------------------------------------------------------------------
  createModuleTest({
    name: 'partnertp teleports to the partner, charges and starts the cooldown',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: TP,
    player: ME,
    currency: 100,
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0));
    },
    test: async function () {
      const r = await this.runCommand('partnertp');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      const tp = this.client.stubs.gameserver.gameServerControllerTeleportPlayer!;
      expect(tp).to.have.been.calledOnce;
      expect(tp.firstCall.args[1]).to.equal(this.pog.playerId);
      expect(tp.firstCall.args[2]).to.deep.include({ x: 100, y: 64, z: -50 });
      expect(balance(this, this.pog.playerId)).to.equal(75);
      expect(this.pms()).to.deep.equal(['Teleported to Bob (25 coins).']);
      expect(this.client.pmsTo('g-bob')).to.deep.equal(['Alice teleported to you.']);

      const again = await this.runCommand('partnertp');
      expect(this.userError(again)).to.equal('You can teleport to your partner again in 10m.');
      expect(balance(this, this.pog.playerId)).to.equal(75);
    },
  }),

  createModuleTest({
    name: 'parallel partnertp charges once',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: TP,
    currency: 100,
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0));
    },
    test: async function () {
      const results = await Promise.all([this.runCommand('partnertp'), this.runCommand('partnertp'), this.runCommand('partnertp')]);
      expect(results.filter((r) => r.success)).to.have.length(1);
      expect(balance(this, this.pog.playerId)).to.equal(75);
    },
  }),

  createModuleTest({
    name: 'partnertp refunds and clears the cooldown when the game cannot teleport',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: TP,
    currency: 100,
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0));
      this.client.stubs.gameserver.gameServerControllerTeleportPlayer!.rejects(new Error('not supported'));
    },
    test: async function () {
      const r = await this.runCommand('partnertp');
      expect(this.userError(r)).to.equal('The teleport failed. This server may not support teleporting players. You were not charged.');
      expect(balance(this, this.pog.playerId)).to.equal(100);
      expect(rows(this, 'marriage_tp_cooldown')).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'partnertp refuses: no permission, single, partner offline, too poor',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: TP,
    currency: 10,
    otherPlayers: [BOB, { ...CAROL, online: false }],
    test: async function () {
      expect(this.userError(await this.runCommand('partnertp'))).to.equal('You are not married. Propose with /marry <player>.');
      seedMarriage(this, me(this), other(this, 1));
      expect(this.userError(await this.runCommand('partnertp'))).to.equal('Carol is not online.');
    },
  }),

  createModuleTest({
    name: 'partnertp too poor and without permission',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: TP,
    currency: 10,
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0));
    },
    test: async function () {
      expect(this.userError(await this.runCommand('partnertp'))).to.equal('A teleport to your partner costs 25 coins and you have 10 coins.');
      expect(this.client.stubs.gameserver.gameServerControllerTeleportPlayer).to.not.have.been.called;
    },
  }),

  createModuleTest({
    name: 'partnertp needs MARRIAGE_TELEPORT',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    test: async function () {
      expect(this.userError(await this.runCommand('partnertp'))).to.equal('You do not have permission to teleport to your partner.');
    },
  }),

  // ---- divorce ------------------------------------------------------------------------------
  createModuleTest({
    name: 'divorce ends it for both, charges the fee once and tells the partner',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: [],
    player: ME,
    currency: 150,
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0));
    },
    test: async function () {
      const results = await Promise.all([this.runCommand('divorce'), this.runCommand('divorce')]);
      expect(results.filter((r) => r.success)).to.have.length(1);
      expect(rows(this, 'marriage_partner')).to.have.length(0);
      expect(balance(this, this.pog.playerId)).to.equal(50);
      expect(this.pms()).to.include('You are divorced from Bob. You paid 100 coins.');
      expect(this.client.pmsTo('g-bob')).to.deep.equal(['Alice divorced you. You are no longer married. Propose again with /marry <player>.']);
      expect(broadcasts(this)).to.deep.equal([]);
      expect(rows(this, 'marriage_busy')).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'divorce refuses singles and players who cannot pay',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: [],
    currency: 20,
    userConfig: { announceDivorces: true },
    otherPlayers: [BOB],
    test: async function () {
      expect(this.userError(await this.runCommand('divorce'))).to.equal('You are not married.');
      seedMarriage(this, me(this), other(this, 0));
      expect(this.userError(await this.runCommand('divorce'))).to.equal('A divorce costs 100 coins and you have 20 coins.');
      expect(rows(this, 'marriage_partner')).to.have.length(2);
    },
  }),

  createModuleTest({
    name: 'forcedivorce: staff end a marriage for free; others are refused',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: MANAGE,
    otherPlayers: [BOB, CAROL],
    setup: function () {
      seedMarriage(this, other(this, 0), other(this, 1));
    },
    test: async function () {
      const r = await this.runCommand('forcedivorce', { target: this.otherPlayers[0]!.pog });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(rows(this, 'marriage_partner')).to.have.length(0);
      expect(this.pms()).to.deep.equal(['Ended the marriage of Bob and Carol.']);
      expect(this.client.pmsTo('g-bob')).to.deep.equal(['Staff ended your marriage. You are no longer married.']);
      expect(this.client.pmsTo('g-carol')).to.deep.equal(['Staff ended your marriage. You are no longer married.']);
    },
  }),

  createModuleTest({
    name: 'forcedivorce needs MARRIAGE_MANAGE',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    otherPlayers: [BOB, CAROL],
    setup: function () {
      seedMarriage(this, other(this, 0), other(this, 1));
    },
    test: async function () {
      const r = await this.runCommand('forcedivorce', { target: this.otherPlayers[0]!.pog });
      expect(this.userError(r)).to.equal('You do not have permission to end marriages.');
      expect(rows(this, 'marriage_partner')).to.have.length(2);
    },
  }),

  // ---- anniversaries ------------------------------------------------------------------------
  createModuleTest({
    name: 'anniversary on day 7 pays both partners once, also with repeated and parallel runs',
    module: MODULE,
    now: NOW,
    settings: ECON,
    player: ME,
    currency: 0,
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0), iso(-7 * DAY - 3600000));
    },
    test: async function () {
      const first = await this.runCronJob('anniversary-check');
      expect(first.success, JSON.stringify(first.logs)).to.be.true;
      await Promise.all([this.runCronJob('anniversary-check'), this.runCronJob('anniversary-check')]);
      expect(balance(this, this.pog.playerId)).to.equal(50);
      expect(balance(this, this.otherPlayers[0]!.pog.playerId)).to.equal(550);
      expect(broadcasts(this)).to.deep.equal(['Alice and Bob celebrate 7 days of marriage! They both get 50 coins.']);
      expect(this.pms()).to.deep.equal(['Happy anniversary! You and Bob are married 7 days. You both get 50 coins.']);
    },
  }),

  createModuleTest({
    name: 'anniversary picks the largest matching bonus (day 210 = 7 and 30) and skips non-anniversaries',
    module: MODULE,
    now: NOW,
    settings: ECON,
    currency: 0,
    otherPlayers: [BOB, CAROL, DAVE],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0), iso(-210 * DAY - 60000));
      seedMarriage(this, other(this, 1), other(this, 2), iso(-8 * DAY));
    },
    test: async function () {
      const r = await this.runCronJob('anniversary-check');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(balance(this, this.pog.playerId)).to.equal(250);
      expect(balance(this, this.otherPlayers[0]!.pog.playerId)).to.equal(750);
      expect(balance(this, this.otherPlayers[1]!.pog.playerId)).to.equal(500);
      expect(balance(this, this.otherPlayers[2]!.pog.playerId)).to.equal(500);
      expect(broadcasts(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    name: 'anniversary ignores half-written marriages and only announces when the economy is off',
    module: MODULE,
    now: NOW,
    player: ME,
    settings: NO_ECON,
    currency: 0,
    otherPlayers: [BOB, CAROL],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0), iso(-30 * DAY - 60000));
      seedSide(this, this.otherPlayers[1]!.pog.playerId, 'missing-player', 'Ghost', iso(-7 * DAY - 60000));
    },
    test: async function () {
      const r = await this.runCronJob('anniversary-check');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(balance(this, this.pog.playerId)).to.equal(0);
      expect(broadcasts(this)).to.deep.equal(['Alice and Bob celebrate 30 days of marriage!']);
    },
  }),

  // ---- code review fixes --------------------------------------------------------------------
  createModuleTest({
    name: 'gift fee has no float rounding error (1.1% of 3000 = 33, not 34)',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    currency: 5000,
    userConfig: { giftFeePercent: 1.1, giftMax: 0 },
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0));
    },
    test: async function () {
      const r = await this.runCommand('partnergift', { amount: 3000 });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(balance(this, this.pog.playerId)).to.equal(5000 - 3000 - 33);
      expect(balance(this, this.otherPlayers[0]!.pog.playerId)).to.equal(3500);
    },
  }),

  createModuleTest({
    name: 'gift is refused while a divorce holds the marriage, and to a one-sided (ex) partner',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    currency: 500,
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0));
    },
    test: async function () {
      const bob = this.otherPlayers[0]!;
      // A divorce is running: it holds both busy gates.
      this.variables.insert({ key: 'marriage_busy', value: '1', playerId: this.pog.playerId, gameServerId: this.gameServerId, moduleId: this.moduleId, expiresAt: iso(60000) });
      expect(this.userError(await this.runCommand('partnergift', { amount: 100 }))).to.equal(
        'Your last gift or a divorce is still being handled. Try again in a moment.',
      );
      for (const r of rows(this, 'marriage_busy')) this.variables.delete((r as any).id, NOW);
      // The divorce ended Bob's side: Alice's leftover row no longer counts as a marriage.
      const bobRow = rows(this, 'marriage_partner').find((r) => r.playerId === bob.pog.playerId) as any;
      this.variables.delete(bobRow.id, NOW);
      expect(this.userError(await this.runCommand('partnergift', { amount: 100 }))).to.equal('You are no longer married to Bob.');
      expect(balance(this, this.pog.playerId)).to.equal(500);
      expect(balance(this, bob.pog.playerId)).to.equal(500);
      expect(rows(this, 'marriage_busy')).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'a one-sided marriage gives no partnertp and is divorced for free',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: TP,
    currency: 100,
    otherPlayers: [BOB],
    setup: function () {
      seedSide(this, this.pog.playerId, this.otherPlayers[0]!.pog.playerId, 'Bob', iso(-DAY));
    },
    test: async function () {
      expect(this.userError(await this.runCommand('partnertp'))).to.equal('You are not married. Propose with /marry <player>.');
      const r = await this.runCommand('divorce');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(balance(this, this.pog.playerId)).to.equal(100);
      expect(rows(this, 'marriage_partner')).to.have.length(0);
      expect(this.client.stubs.gameserver.gameServerControllerTeleportPlayer).to.not.have.been.called;
    },
  }),

  createModuleTest({
    name: 'divorce keeps the fee only when it went through; a failed partner cleanup is reported, not crashed',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: [],
    currency: 150,
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0));
      const store = this.variables;
      const bobId = this.otherPlayers[0]!.pog.playerId;
      this.client.stubs.variable.variableControllerDelete!.callsFake(async (id: string) => {
        const row = (store.all as any[]).find((x) => x.id === id);
        if (row?.key === 'marriage_partner' && row.playerId === bobId) throw new Error('database down');
        store.delete(id, NOW);
        return ok({}) as any;
      });
    },
    test: async function () {
      const r = await this.runCommand('divorce');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(balance(this, this.pog.playerId)).to.equal(50);
      expect(marriageOf(this, this.pog.playerId)).to.equal(null);
      expect(rows(this, 'marriage_busy')).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'forcedivorce tells staff when the partner side could not be removed',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: MANAGE,
    otherPlayers: [BOB, CAROL],
    setup: function () {
      seedMarriage(this, other(this, 0), other(this, 1));
      const store = this.variables;
      const carolId = this.otherPlayers[1]!.pog.playerId;
      this.client.stubs.variable.variableControllerDelete!.callsFake(async (id: string) => {
        const row = (store.all as any[]).find((x) => x.id === id);
        if (row?.key === 'marriage_partner' && row.playerId === carolId) throw new Error('database down');
        store.delete(id, NOW);
        return ok({}) as any;
      });
    },
    test: async function () {
      const r = await this.runCommand('forcedivorce', { target: this.otherPlayers[0]!.pog });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal(["Ended the marriage of Bob, but Carol's side could not be removed. Run forcedivorce Carol too."]);
    },
  }),

  createModuleTest({
    name: 'anniversary pays nobody when the couple divorced after the list was read',
    module: MODULE,
    now: NOW,
    settings: ECON,
    player: ME,
    currency: 0,
    otherPlayers: [BOB],
    setup: function () {
      seedMarriage(this, me(this), other(this, 0), iso(-7 * DAY - 3600000));
      // The first (list) search sees the marriage; by the re-check Bob's side is gone.
      const store = this.variables;
      const bobId = this.otherPlayers[0]!.pog.playerId;
      let listed = false;
      this.client.stubs.variable.variableControllerSearch!.callsFake(async (query: any) => {
        if (listed && query?.filters?.playerId?.[0] === bobId) {
          const bobRow = (store.all as any[]).find((x) => x.key === 'marriage_partner' && x.playerId === bobId);
          if (bobRow) store.delete(bobRow.id, NOW);
        }
        if (query?.filters?.key?.[0] === 'marriage_partner' && !query?.filters?.playerId) listed = true;
        const { results, ...meta } = store.search(query ?? {}, NOW);
        return paginated(results, meta);
      });
    },
    test: async function () {
      const r = await this.runCronJob('anniversary-check');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(balance(this, this.pog.playerId)).to.equal(0);
      expect(balance(this, this.otherPlayers[0]!.pog.playerId)).to.equal(500);
      expect(broadcasts(this)).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'anniversary pays nobody when a partner has no player on this server',
    module: MODULE,
    now: NOW,
    settings: ECON,
    player: ME,
    currency: 0,
    setup: function () {
      seedMarriage(this, me(this), { id: 'zz-gone-player', name: 'Ghost' }, iso(-7 * DAY - 3600000));
    },
    test: async function () {
      const r = await this.runCronJob('anniversary-check');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(balance(this, this.pog.playerId)).to.equal(0);
      expect(this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency).to.not.have.been.called;
    },
  }),

  createModuleTest({
    name: 'a wedding voids the other open proposals of both partners',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: USE,
    otherPlayers: [BOB, CAROL],
    setup: function () {
      seedProposal(this, 0);
      seedProposal(this, 1);
    },
    test: async function () {
      const r = await this.runCommand('acceptmarry', { player: 'Bob' });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(proposals(this)).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'denymarry of a proposal that is already gone says so',
    module: MODULE,
    now: NOW,
    settings: ECON,
    permissions: [],
    otherPlayers: [BOB],
    setup: function () {
      seedProposal(this, 0);
      this.client.stubs.variable.variableControllerDelete!.rejects(new Error('not found'));
    },
    test: async function () {
      expect(this.userError(await this.runCommand('denymarry'))).to.equal('The proposal from Bob is no longer open.');
      expect(this.client.pmsTo('g-bob')).to.deep.equal([]);
    },
  }),
];

describe('marriage', () => {
  for (const t of tests) t.run();
});
