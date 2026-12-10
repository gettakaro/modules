import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import sinon from 'sinon';
import { createModuleTest, single, paginated, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const NOW = new Date('2026-12-10T12:00:00.000Z');
const HOUR = 3600000;
const SETTINGS = { commandPrefix: '/', currencyName: 'coins', economyEnabled: 'true' };
const MANAGE = [{ permission: 'ITEM_BINGO_MANAGE' }];
const NINE = ['wood', 'stone', 'iron', 'rope', 'cloth', 'nails', 'glass', 'wire', 'cement'];
const CUSTOM = { games: { custom: { items: NINE, removeCommand: '' } } };

type Who = { player: any; pog: any };
type Inv = Record<string, Array<{ code: string; quantity: number }> | null>;

// The harness runs commands as one acting player; switch it to act as another.
function actAs(t: any, who: Who) {
  t.first ??= { player: t.context.player, pog: t.context.pog };
  t.context.player = who.player;
  t.context.pog = who.pog;
}
const me = (t: any): Who => t.first ?? { player: t.player, pog: t.pog };
const pmsOf = (t: ModuleTest, who: Who) => t.client.pmsTo(who.pog.gameId);
const broadcasts = (t: ModuleTest) => t.messages.filter((m) => m.recipientGameId === undefined).map((m) => m.message);
const balance = (t: ModuleTest, who: Who) => t.currency.balanceOf(who.player.id);
const rowsLike = (t: ModuleTest, prefix: string) => t.variables.all.filter((r) => r.key.startsWith(prefix));

async function run(t: any, who: Who, args: Record<string, unknown> = {}) {
  actAs(t, who);
  return t.runCommand('bingo', { action: 'card', hours: 0, ...args });
}
async function ok(t: any, who: Who, args: Record<string, unknown> = {}) {
  const r = await run(t, who, args);
  expect(r.success, `${JSON.stringify(args)}: ${t.userError(r) ?? JSON.stringify(r.logs)}`).to.be.true;
  return r;
}
async function fails(t: any, who: Who, args: Record<string, unknown>, msg: string) {
  const r = await run(t, who, args);
  expect(r.success, JSON.stringify(args)).to.be.false;
  expect(t.userError(r)).to.equal(msg);
}

/** Item catalog of the server, a tracking controller with a per-player inventory, and the game type. */
function addGame(t: ModuleTest, opts: { catalog?: string[]; inventory: Inv; type?: string }) {
  const catalog = opts.catalog ?? NINE;
  t.client.stubs.item.itemControllerSearch!.callsFake(async (q: any) =>
    paginated(
      catalog
        .filter((c) => (q?.filters?.code ?? []).includes(c))
        .map((c, i) => ({ id: `item-${i}`, code: c, name: c[0]!.toUpperCase() + c.slice(1) })),
    ),
  );
  if (opts.type) {
    t.client.stubs.gameserver.gameServerControllerGetOne!.callsFake(async (id: string) => single({ id, name: 'Test server', type: opts.type }));
  }
  const tracking = {
    trackingControllerGetInventoryAt: sinon.stub().callsFake(async (input: { playerId: string; at: string }) => {
      const items = opts.inventory[input.playerId];
      return single(
        items === null || items === undefined
          ? { at: input.at, changesApplied: 0, items: [], truncated: false }
          : { at: input.at, snapshotTime: input.at, changesApplied: 0, truncated: false, items: items.map((i, n) => ({ itemId: `inv-${n}`, ...i })) },
      );
    }),
  };
  const base = t.client.asClient;
  t.client.asClient = new Proxy(base, {
    get(target, property) {
      if (property === 'tracking') return tracking;
      return Reflect.get(target, property);
    },
  });
  return tracking;
}

function cardOf(t: ModuleTest, who: Who) {
  const row = t.variables.all.find((r) => r.key.startsWith('bingo_card:') && r.playerId === who.pog.playerId);
  return row ? JSON.parse(row.value) : null;
}

/** Inventory holding the items of these card squares (amount each). */
function holding(t: ModuleTest, who: Who, squares: number[], amount = 1) {
  const card = cardOf(t, who);
  return squares.map((i) => ({ code: card.items[i], quantity: amount }));
}

const BASE = {
  module: MODULE,
  now: NOW,
  settings: SETTINGS,
  permissions: MANAGE,
  player: { name: 'Alice' },
  otherPlayers: [{ name: 'Bob' }, { name: 'Carol' }],
};

const tests = [
  createModuleTest({
    ...BASE,
    name: 'staff start a round; cards show as 3 lines plus a status line; the same card comes back',
    userConfig: CUSTOM,
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await ok(this, me(this), { action: 'start' });
      expect(broadcasts(this)).to.deep.equal(['Item bingo has started! Type /bingo to see your card. First full line wins 1,000 coins. Ends in 7d.']);
      await ok(this, me(this));
      const card = cardOf(this, me(this));
      expect(card.items).to.have.length(9);
      expect(new Set(card.items).size).to.equal(9);
      const pms = pmsOf(this, me(this));
      expect(pms[0]).to.equal('Round started with the custom item list (9 items).');
      expect(pms.slice(1, 4)).to.have.length(3);
      for (const line of pms.slice(1, 4)) expect(line).to.match(/^\[ \] \w+ \| \[ \] \w+ \| \[ \] \w+$/);
      expect(pms[4]).to.equal('0/9 marked. Get the items, then type /bingo check. Ends in 7d.');
      await ok(this, me(this));
      expect(cardOf(this, me(this))).to.deep.equal(card);
      expect(rowsLike(this, 'bingo_card:')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'players without the permission cannot start or stop; no round = clear message',
    permissions: [],
    userConfig: CUSTOM,
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await fails(this, me(this), { action: 'start' }, 'Only staff can do that.');
      await fails(this, me(this), { action: 'stop' }, 'Only staff can do that.');
      await fails(this, me(this), {}, 'No bingo round is running right now. Type /bingo winners to see the last winners.');
      await fails(this, me(this), { action: 'dance' }, 'Use /bingo, /bingo check, /bingo winners or /bingo top.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'auto picks the item list by game type (7D2D) and skips codes this server does not know',
    setup: function () {
      addGame(this, {
        type: 'SEVENDAYSTODIE',
        catalog: ['resourceWood', 'resourceRockSmall', 'resourceFeather', 'resourceYuccaFibers', 'resourceCloth', 'resourceScrapIron', 'resourceClayLump', 'resourceBone', 'resourceAnimalFat', 'resourceLeather'],
        inventory: {},
      });
    },
    test: async function () {
      await ok(this, me(this), { action: 'start', hours: 24 });
      expect(pmsOf(this, me(this))[0]).to.equal('Round started with the sevenDaysToDie item list (10 items).');
      await ok(this, me(this));
      expect(cardOf(this, me(this)).items.every((c: string) => c.startsWith('resource'))).to.be.true;
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'auto on a generic server picks the list that matches the item catalog (Minecraft codes)',
    setup: function () {
      addGame(this, {
        type: 'GENERIC',
        catalog: ['oak_log', 'cobblestone', 'coal', 'iron_ingot', 'copper_ingot', 'wheat', 'bread', 'apple', 'string', 'bone'].map((c) => `minecraft:${c}`),
        inventory: {},
      });
    },
    test: async function () {
      await ok(this, me(this), { action: 'start' });
      expect(pmsOf(this, me(this))[0]).to.equal('Round started with the minecraft item list (10 items).');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'fewer than 9 usable items: start fails with a clear message and no round',
    userConfig: { itemList: 'custom', games: { custom: { items: ['wood', 'stone'], removeCommand: '' } } },
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await fails(this, me(this), { action: 'start' }, 'The custom item list has 2 usable items; a bingo card needs at least 9. Add items in the module config.');
      expect(rowsLike(this, 'bingo_round')).to.have.length(0);
      expect(rowsLike(this, 'bingo_start_lock')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a second start while a round runs is refused',
    userConfig: CUSTOM,
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await ok(this, me(this), { action: 'start' });
      await fails(this, me(this), { action: 'start' }, 'A bingo round is already running. Stop it first.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'check: unreadable inventory gives a clear message and marks nothing',
    userConfig: CUSTOM,
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await ok(this, me(this), { action: 'start' });
      await fails(
        this,
        me(this),
        { action: 'check' },
        'Bingo cannot read your inventory. This game may not report inventories to Takaro, or yours was not synced yet. Try again in a few minutes.',
      );
      expect(cardOf(this, me(this)).marks.some(Boolean)).to.be.false;
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'check marks held items (quantity per square), and marks stay after the items are gone',
    userConfig: { ...CUSTOM, quantityPerSquare: 5 },
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const inv = (this as any).inv as Inv;
      const alice = me(this);
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      const card = cardOf(this, alice);
      inv[alice.pog.playerId] = [
        { code: card.items[0], quantity: 3 },
        { code: card.items[0], quantity: 2 }, // two stacks count together
        { code: card.items[4], quantity: 4 }, // not enough
      ];
      await ok(this, alice, { action: 'check' });
      expect(cardOf(this, alice).marks).to.deep.equal([true, false, false, false, false, false, false, false, false]);
      expect(pmsOf(this, alice)).to.include(`Marked: ${card.names[0]}. 1/9 done.`);
      inv[alice.pog.playerId] = [];
      await ok(this, alice, { action: 'check' });
      expect(cardOf(this, alice).marks[0]).to.be.true;
      expect(pmsOf(this, alice).at(-1)).to.equal('Nothing new to mark (1/9). Inventories update every few minutes.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'first line wins place 1 once, even with two checks at the same moment',
    userConfig: CUSTOM,
    currency: 0,
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const inv = (this as any).inv as Inv;
      const alice = me(this);
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      inv[alice.pog.playerId] = holding(this, alice, [0, 4, 8]);
      actAs(this, alice);
      const [a, b] = await Promise.all([
        this.runCommand('bingo', { action: 'check', hours: 0 }),
        this.runCommand('bingo', { action: 'check', hours: 0 }),
      ]);
      expect(a.success && b.success, JSON.stringify([a.logs, b.logs])).to.be.true;
      expect(balance(this, alice)).to.equal(1000);
      expect(broadcasts(this).filter((m) => m.startsWith('BINGO!'))).to.deep.equal(['BINGO! Alice completed a line and takes place 1.']);
      // A later check does not pay again.
      await ok(this, alice, { action: 'check' });
      expect(balance(this, alice)).to.equal(1000);
      expect(rowsLike(this, 'bingo_win:')).to.have.length(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'two players finishing a line at once get place 1 and 2, each paid once; place 3 ends the round',
    userConfig: CUSTOM,
    currency: 0,
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const inv = (this as any).inv as Inv;
      const [alice, bob, carol] = [me(this), this.otherPlayers[0]!, this.otherPlayers[1]!];
      await ok(this, alice, { action: 'start' });
      for (const p of [alice, bob, carol]) await ok(this, p);
      inv[alice.pog.playerId] = holding(this, alice, [0, 1, 2]);
      inv[bob.pog.playerId] = holding(this, bob, [2, 5, 8]);
      actAs(this, alice);
      const pa = this.runCommand('bingo', { action: 'check', hours: 0 });
      actAs(this, bob);
      const pb = this.runCommand('bingo', { action: 'check', hours: 0 });
      const [a, b] = await Promise.all([pa, pb]);
      expect(a.success && b.success, JSON.stringify([a.logs, b.logs])).to.be.true;
      expect([balance(this, alice), balance(this, bob)].sort()).to.deep.equal([1000, 500].sort());
      inv[carol.pog.playerId] = holding(this, carol, [2, 4, 6]);
      await ok(this, carol, { action: 'check' });
      expect(balance(this, carol)).to.equal(250);
      expect(broadcasts(this).at(-1)).to.match(/^Item bingo is over \(all prizes are won\)\. Winners: 1\. (Alice|Bob), 2\. (Alice|Bob), 3\. Carol\.$/);
      await fails(this, alice, {}, 'No bingo round is running right now. Type /bingo winners to see the last winners.');
      await ok(this, alice, { action: 'winners' });
      expect(pmsOf(this, alice).at(-1)).to.match(/^Last round: 1\. \w+, 2\. \w+, 3\. Carol\.$/);
      await ok(this, alice, { action: 'top' });
      expect(pmsOf(this, alice).at(-1)).to.match(/^Bingo wins: 1\. \w+ \(1\), 2\. \w+ \(1\), 3\. \w+ \(1\)\.$/);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a line after all places are won pays nothing; full card bonus paid once; prize 0 works',
    userConfig: { ...CUSTOM, prizes: [{ currency: 0, items: [] }], endWhenAllPlacesWon: false, fullCardBonus: { currency: 300, items: [] } },
    currency: 0,
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const inv = (this as any).inv as Inv;
      const [alice, bob] = [me(this), this.otherPlayers[0]!];
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      await ok(this, bob);
      inv[alice.pog.playerId] = holding(this, alice, [0, 1, 2]);
      await ok(this, alice, { action: 'check' });
      expect(balance(this, alice)).to.equal(0);
      expect(broadcasts(this).at(-1)).to.equal('BINGO! Alice completed a line and takes place 1.');
      inv[bob.pog.playerId] = holding(this, bob, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
      actAs(this, bob);
      const [a, b] = await Promise.all([
        this.runCommand('bingo', { action: 'check', hours: 0 }),
        this.runCommand('bingo', { action: 'check', hours: 0 }),
      ]);
      expect(a.success && b.success, JSON.stringify([a.logs, b.logs])).to.be.true;
      expect(pmsOf(this, bob)).to.include('Bingo! You completed a line, but all 1 prizes are already won.');
      expect(balance(this, bob)).to.equal(300);
      expect(broadcasts(this).filter((m) => m.startsWith('FULL CARD'))).to.deep.equal(['FULL CARD! Bob marked all 9 bingo squares.']);
      // Bob's line came after the only prize: the winners list shows prize places only.
      await ok(this, bob, { action: 'winners' });
      expect(pmsOf(this, bob).slice(-2)).to.deep.equal(['This round: 1. Alice.', 'Full card: Bob.']);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a refused payout is kept and paid on the next bingo command, once',
    userConfig: CUSTOM,
    currency: 0,
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
      const err: any = new Error('Request failed with status code 400');
      err.response = { status: 400 };
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.onFirstCall().rejects(err);
    },
    test: async function () {
      const inv = (this as any).inv as Inv;
      const alice = me(this);
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      inv[alice.pog.playerId] = holding(this, alice, [3, 4, 5]);
      await ok(this, alice, { action: 'check' });
      expect(balance(this, alice)).to.equal(0);
      expect(pmsOf(this, alice)).to.include('Part of your prize could not be given now. Type /bingo later to get it.');
      expect(rowsLike(this, 'bingo_pending:')).to.have.length(1);
      actAs(this, alice);
      await Promise.all([this.runCommand('bingo', { action: 'card', hours: 0 }), this.runCommand('bingo', { action: 'card', hours: 0 })]);
      expect(balance(this, alice)).to.equal(1000);
      expect(rowsLike(this, 'bingo_pending:')).to.have.length(0);
      await ok(this, alice);
      expect(balance(this, alice)).to.equal(1000);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'consume mode: a square is marked only after the game confirms the removal, once per square',
    userConfig: { ...CUSTOM, consumeItems: true, games: { custom: { items: NINE, removeCommand: 'clear {name} {item} {amount}' } } },
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const inv = (this as any).inv as Inv;
      const alice = me(this);
      const exec = this.client.stubs.gameserver.gameServerControllerExecuteCommand!;
      exec.callsFake(async (_id: string, body?: { command: string }) => {
        const refused = Boolean(body?.command.includes(` ${cardOf(this, alice).items[1]} `));
        return single({ success: !refused, rawResult: refused ? 'No items were found on player Alice' : 'Removed 1 item(s) from player Alice' });
      });
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      const card = cardOf(this, alice);
      inv[alice.pog.playerId] = holding(this, alice, [0, 1]);
      actAs(this, alice);
      await Promise.all([this.runCommand('bingo', { action: 'check', hours: 0 }), this.runCommand('bingo', { action: 'check', hours: 0 })]);
      const removes0 = exec.getCalls().filter((c: any) => c.args[1].command === `clear Alice ${card.items[0]} 1`);
      expect(removes0).to.have.length(1);
      expect(cardOf(this, alice).marks.slice(0, 2)).to.deep.equal([true, false]);
      expect(pmsOf(this, alice)).to.include(`Could not take ${card.names[1]} from your inventory. Try again.`);
      // The failed square can be tried again; the marked one is not removed twice.
      await ok(this, alice, { action: 'check' });
      expect(exec.getCalls().filter((c: any) => c.args[1].command === `clear Alice ${card.items[0]} 1`)).to.have.length(1);
      expect(exec.getCalls().filter((c: any) => c.args[1].command === `clear Alice ${card.items[1]} 1`).length).to.be.greaterThan(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'consume mode without a remove command for this game: the round does not start',
    userConfig: { ...CUSTOM, consumeItems: true },
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await fails(this, me(this), { action: 'start' }, "'Take the items' is on, but the custom item list has no remove command. Fix it, or turn 'Take the items' off.");
      expect(rowsLike(this, 'bingo_round')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'consume mode: a timeout is unsure, so the square is not taken again (no double take)',
    userConfig: { ...CUSTOM, consumeItems: true, games: { custom: { items: NINE, removeCommand: 'clear {gameId} {item} {amount}' } } },
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const alice = me(this);
      const exec = this.client.stubs.gameserver.gameServerControllerExecuteCommand!;
      exec.rejects(new Error('timeout of 10000ms exceeded'));
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      ((this as any).inv as Inv)[alice.pog.playerId] = holding(this, alice, [0]);
      await ok(this, alice, { action: 'check' });
      await ok(this, alice, { action: 'check' });
      expect(exec.callCount).to.equal(1);
      expect(cardOf(this, alice).marks[0]).to.be.false;
      expect(pmsOf(this, alice).at(-1)).to.equal(`Could not confirm taking ${cardOf(this, alice).names[0]}. If the items are still there, check again in 15 minutes.`);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'consume mode: a partial removal counts, the next check asks only for the rest; names with spaces are quoted',
    userConfig: {
      ...CUSTOM,
      consumeItems: true,
      quantityPerSquare: 5,
      games: { custom: { items: NINE, removeCommand: 'clear {name} {item} {amount}' } },
    },
    player: { name: 'Al ice' },
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const alice = me(this);
      const exec = this.client.stubs.gameserver.gameServerControllerExecuteCommand!;
      exec.onFirstCall().resolves(single({ success: true, rawResult: 'Removed 3 item(s) from player' }));
      exec.onSecondCall().resolves(single({ success: true, rawResult: 'Removed 2 item(s) from player' }));
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      const card = cardOf(this, alice);
      const inv = (this as any).inv as Inv;
      inv[alice.pog.playerId] = holding(this, alice, [0], 5);
      await ok(this, alice, { action: 'check' });
      expect(exec.getCall(0).args[1]!.command).to.equal(`clear "Al ice" ${card.items[0]} 5`);
      expect(cardOf(this, alice).marks[0]).to.be.false;
      inv[alice.pog.playerId] = holding(this, alice, [0], 2);
      await ok(this, alice, { action: 'check' });
      expect(exec.getCall(1).args[1]!.command).to.equal(`clear "Al ice" ${card.items[0]} 2`);
      expect(cardOf(this, alice).marks[0]).to.be.true;
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'consume mode: an invalid success pattern stops the start (no silent fallback)',
    userConfig: { ...CUSTOM, consumeItems: true, removeSuccessPattern: 'Removed (', games: { custom: { items: NINE, removeCommand: 'clear {gameId} {item} {amount}' } } },
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await fails(this, me(this), { action: 'start' }, "'Take the items' is on, but a remove answer text is not a valid pattern. Fix it, or turn 'Take the items' off.");
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'consume mode: an unexpected reply is unsure (no retry), "Removed 0" is a clean failure, a name that needs cleaning is never sent',
    userConfig: { ...CUSTOM, consumeItems: true, games: { custom: { items: NINE, removeCommand: 'clear {name} {item} {amount}' } } },
    player: { name: 'Steve™' },
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const alice = me(this);
      const exec = this.client.stubs.gameserver.gameServerControllerExecuteCommand!;
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      ((this as any).inv as Inv)[alice.pog.playerId] = holding(this, alice, [0]);
      await ok(this, alice, { action: 'check' });
      expect(exec.callCount).to.equal(0);
      expect(pmsOf(this, alice)).to.include('Your name cannot be used in the remove command. Ask an admin to use {gameId} in it.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'consume mode: "Took 1" (no match) is unsure and not retried; "Removed 0" fails and may be retried',
    userConfig: { ...CUSTOM, consumeItems: true, games: { custom: { items: NINE, removeCommand: 'clear {gameId} {item} {amount}' } } },
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const alice = me(this);
      const exec = this.client.stubs.gameserver.gameServerControllerExecuteCommand!;
      exec.callsFake(async (_id: string, body?: { command: string }) =>
        single({ success: true, rawResult: body?.command.includes(` ${cardOf(this, alice).items[0]} `) ? 'Took 1 item' : 'Removed 0 item(s)' }),
      );
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      const card = cardOf(this, alice);
      ((this as any).inv as Inv)[alice.pog.playerId] = holding(this, alice, [0, 1]);
      await ok(this, alice, { action: 'check' });
      await ok(this, alice, { action: 'check' });
      const calls = (code: string) => exec.getCalls().filter((c: any) => c.args[1].command.includes(` ${code} `)).length;
      expect(calls(card.items[0])).to.equal(1);
      expect(calls(card.items[1])).to.equal(2);
      expect(cardOf(this, alice).marks.slice(0, 2)).to.deep.equal([false, false]);
      expect(rowsLike(this, 'bingo_part:')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'consume mode: an empty answer (Minecraft through Takaro) counts as taken, once per square',
    userConfig: { ...CUSTOM, consumeItems: true, games: { custom: { items: NINE, removeCommand: 'clear {name} {item} {amount}' } } },
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const alice = me(this);
      const exec = this.client.stubs.gameserver.gameServerControllerExecuteCommand!;
      exec.callsFake(async () => single({ success: true, rawResult: '' }));
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      const card = cardOf(this, alice);
      ((this as any).inv as Inv)[alice.pog.playerId] = holding(this, alice, [0]);
      actAs(this, alice);
      await Promise.all([this.runCommand('bingo', { action: 'check', hours: 0 }), this.runCommand('bingo', { action: 'check', hours: 0 })]);
      await ok(this, alice, { action: 'check' });
      expect(exec.getCalls().filter((c: any) => c.args[1].command === `clear Alice ${card.items[0]} 1`)).to.have.length(1);
      expect(cardOf(this, alice).marks[0]).to.equal(true);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a pending prize from an old round is still paid rounds later',
    userConfig: CUSTOM,
    currency: 0,
    setup: function () {
      addGame(this, { inventory: {} });
      this.variables.insert({
        key: 'bingo_pending:oldround:place',
        value: JSON.stringify({ currency: 70, items: [] }),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
        playerId: this.pog.playerId,
      });
    },
    test: async function () {
      const alice = me(this);
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      expect(balance(this, alice)).to.equal(70);
      expect(pmsOf(this, alice)).to.include('Your earlier bingo prize is paid: 70 coins.');
      expect(rowsLike(this, 'bingo_pending:')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'staff stop between auto rounds pauses them',
    userConfig: { ...CUSTOM, autoRounds: true, breakHours: 1 },
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await ok(this, me(this), { action: 'stop' });
      expect(pmsOf(this, me(this)).at(-1)).to.equal('No round is running. Automatic rounds are paused until you type /bingo start.');
      await this.runCronJob('round-tick');
      expect(rowsLike(this, 'bingo_round')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'consume mode: "No items were found" is a clean failure; a taken square shows on the card even if the card save failed',
    userConfig: { ...CUSTOM, consumeItems: true, games: { custom: { items: NINE, removeCommand: 'clear {gameId} {item} {amount}' } } },
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const alice = me(this);
      const exec = this.client.stubs.gameserver.gameServerControllerExecuteCommand!;
      exec.callsFake(async (_id: string, body?: { command: string }) =>
        single({ success: true, rawResult: body?.command.includes(` ${cardOf(this, alice).items[1]} `) ? 'No items were found on player x' : 'Removed 1 item(s) from player x' }),
      );
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      const card = cardOf(this, alice);
      ((this as any).inv as Inv)[alice.pog.playerId] = holding(this, alice, [0, 1]);
      const update = this.client.stubs.variable.variableControllerUpdate!;
      update.callsFake(async () => {
        throw Object.assign(new Error('Request failed with status code 500'), { response: { status: 500 } });
      });
      await ok(this, alice, { action: 'check' });
      expect(pmsOf(this, alice)).to.include(`Could not take ${card.names[1]} from your inventory. Try again.`);
      expect(cardOf(this, alice).marks[0]).to.be.false; // save failed...
      await ok(this, alice);
      expect(pmsOf(this, alice).at(-1)).to.match(/^1\/9 marked\./); // ...but the card view counts the taken square
      expect(pmsOf(this, alice).at(-4)).to.match(/^\[X\] /);
      await ok(this, alice, { action: 'check' });
      expect(exec.getCalls().filter((c: any) => c.args[1].command.includes(` ${card.items[0]} `))).to.have.length(1);
      expect(exec.getCalls().filter((c: any) => c.args[1].command.includes(` ${card.items[1]} `))).to.have.length(2);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a timeout on the place counter keeps the line gate (no skipped place, no second place)',
    userConfig: CUSTOM,
    currency: 0,
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const alice = me(this);
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      ((this as any).inv as Inv)[alice.pog.playerId] = holding(this, alice, [0, 1, 2]);
      const inc = this.client.stubs.variable.variableControllerIncrement!;
      inc.callsFake(async (input: any) => {
        if (String(input?.key).startsWith('bingo_places:')) throw new Error('timeout of 10000ms exceeded');
        return single(this.variables.increment(input, NOW));
      });
      await ok(this, alice, { action: 'check' });
      expect(pmsOf(this, alice)).to.include('Bingo! Your place could not be saved. Type bingo check again in a moment.');
      expect(rowsLike(this, 'bingo_line:')).to.have.length(1);
      expect(balance(this, alice)).to.equal(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'stop on a round whose time is up ends it as "time is up"',
    userConfig: CUSTOM,
    setup: function () {
      addGame(this, { inventory: {} });
      this.variables.insert({
        key: 'bingo_round',
        value: JSON.stringify({ id: 'r1', startedAt: new Date(NOW.getTime() - 200 * HOUR).toISOString(), endsAt: new Date(NOW.getTime() - HOUR).toISOString(), listName: 'custom', pool: NINE.map((c) => ({ code: c, name: c })), need: 1, prizes: [] }),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
      });
    },
    test: async function () {
      await ok(this, me(this), { action: 'stop' });
      expect(broadcasts(this)).to.deep.equal(['Item bingo is over (time is up). Winners: nobody got a full line.']);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'staff stop: the round ends and is announced once',
    userConfig: CUSTOM,
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await ok(this, me(this), { action: 'start' });
      await ok(this, me(this), { action: 'stop' });
      expect(broadcasts(this).at(-1)).to.equal('Item bingo is over (stopped by staff). Winners: nobody got a full line.');
      await fails(this, me(this), { action: 'stop' }, 'No bingo round is running.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'staff stop pauses automatic rounds until staff start again',
    userConfig: { ...CUSTOM, autoRounds: true },
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await ok(this, me(this), { action: 'start' });
      await ok(this, me(this), { action: 'stop' });
      expect(pmsOf(this, me(this)).at(-1)).to.equal('Automatic rounds are paused until you type /bingo start.');
      await this.runCronJob('round-tick');
      expect(broadcasts(this).filter((m) => m.startsWith('A new item bingo round'))).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'the player who takes the last place with a full card gets the bonus before the round ends',
    userConfig: { ...CUSTOM, prizes: [{ currency: 100, items: [] }] },
    currency: 0,
    setup: function () {
      (this as any).inv = {};
      addGame(this, { inventory: (this as any).inv });
    },
    test: async function () {
      const alice = me(this);
      await ok(this, alice, { action: 'start' });
      await ok(this, alice);
      ((this as any).inv as Inv)[alice.pog.playerId] = holding(this, alice, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
      await ok(this, alice, { action: 'check' });
      expect(balance(this, alice)).to.equal(350);
      expect(broadcasts(this).at(-1)).to.equal('Item bingo is over (all prizes are won). Winners: 1. Alice.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'one item written two ways (with and without namespace) is only once in the pool',
    userConfig: { itemList: 'custom', games: { custom: { items: [...NINE.slice(0, 8), 'minecraft:wood'], removeCommand: '' } } },
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await fails(this, me(this), { action: 'start' }, 'The custom item list has 8 usable items; a bingo card needs at least 9. Add items in the module config.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'cron: an overdue round ends once with two overlapping runs; auto rounds start the next one once',
    userConfig: { ...CUSTOM, autoRounds: true },
    setup: function () {
      addGame(this, { inventory: {} });
      this.variables.insert({
        key: 'bingo_round',
        value: JSON.stringify({ id: 'r1', startedAt: new Date(NOW.getTime() - 200 * HOUR).toISOString(), endsAt: new Date(NOW.getTime() - HOUR).toISOString(), listName: 'custom', pool: NINE.map((c) => ({ code: c, name: c })), need: 1, prizes: [] }),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
      });
    },
    test: async function () {
      const [a, b] = await Promise.all([this.runCronJob('round-tick'), this.runCronJob('round-tick')]);
      expect(a.success && b.success, JSON.stringify([a.logs, b.logs])).to.be.true;
      const msgs = broadcasts(this);
      expect(msgs.filter((m) => m.startsWith('Item bingo is over'))).to.deep.equal(['Item bingo is over (time is up). Winners: nobody got a full line.']);
      expect(msgs.filter((m) => m.startsWith('A new item bingo round'))).to.deep.equal(['A new item bingo round has started! Type /bingo to see your card. Ends in 7d.']);
      const round = JSON.parse(rowsLike(this, 'bingo_round')[0]!.value);
      expect(round.id).to.not.equal('r1');
      await this.runCronJob('round-tick');
      expect(broadcasts(this)).to.have.length(2);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'cron: auto rounds off = nothing starts; break hours are respected',
    userConfig: { ...CUSTOM, autoRounds: false },
    setup: function () {
      addGame(this, { inventory: {} });
    },
    test: async function () {
      await this.runCronJob('round-tick');
      expect(rowsLike(this, 'bingo_round')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'cron: within the break after the last round no new round starts',
    userConfig: { ...CUSTOM, autoRounds: true, breakHours: 24 },
    setup: function () {
      addGame(this, { inventory: {} });
      this.variables.insert({
        key: 'bingo_last',
        value: JSON.stringify({ id: 'r0', endedAt: new Date(NOW.getTime() - 2 * HOUR).toISOString() }),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
      });
    },
    test: async function () {
      await this.runCronJob('round-tick');
      expect(rowsLike(this, 'bingo_round')).to.have.length(0);
    },
  }),
];

describe('item-bingo (module-VM)', () => {
  for (const t of tests) t.run();
});
