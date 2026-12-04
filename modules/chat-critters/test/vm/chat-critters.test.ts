import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, paginated, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const group = 'chat-critters suite (module-VM)';

// June: no default seasonal set is active, so picks are deterministic.
const NOW = new Date('2026-06-15T12:00:00.000Z');
const MIN = 60_000;
const ECONOMY_ON = { economyEnabled: 'true' };
const PLAY = { permission: 'CHAT_CRITTERS_PLAY' };
const ADMIN = { permission: 'CHAT_CRITTERS_ADMIN' };
const bonus = (count: number) => ({ permission: 'CHAT_CRITTERS_SELL_BONUS', count });

// The harness runs commands as one acting player; switch it to act as another one.
function actAs(t: any, who: { player: any; pog: any }) {
  t.first ??= { player: t.context.player, pog: t.context.pog };
  t.context.player = who.player;
  t.context.pog = who.pog;
}
const me = (t: any) => t.first ?? { player: t.player, pog: t.pog };

function insert(t: ModuleTest, key: string, value: unknown, extra: Record<string, unknown> = {}) {
  t.variables.insert({ key, value: JSON.stringify(value), gameServerId: t.gameServerId, moduleId: t.moduleId, ...extra });
}
function rows(t: ModuleTest, key: string) {
  return t.variables.all.filter((r) => r.key === key && r.moduleId === t.moduleId);
}
function read(t: ModuleTest, key: string) {
  const row = rows(t, key).find((r) => !r.playerId);
  return row ? JSON.parse(row.value) : undefined;
}
function countOf(t: ModuleTest, playerId: string, critterKey: string) {
  const row = rows(t, `crittercount:${critterKey}`).find((r) => r.playerId === playerId);
  return row ? Number(row.value) : undefined;
}
function setCount(t: ModuleTest, playerId: string, critterKey: string, n: number) {
  t.variables.insert({ key: `crittercount:${critterKey}`, value: String(n), gameServerId: t.gameServerId, moduleId: t.moduleId, playerId });
}
function broadcasts(t: ModuleTest) {
  return t.messages.filter((m) => m.recipientGameId === undefined).map((m) => m.message);
}
// The spawn check reads chat-message events newer than the activity window.
function chatEvents(t: ModuleTest, events: { minutesAgo: number; playerId?: string }[]) {
  t.client.stubs.event.eventControllerSearch?.callsFake(async (query: any) => {
    const since = new Date(query?.greaterThan?.createdAt ?? 0).getTime();
    return paginated(
      events
        .map((e, i) => ({ id: `e${i}`, eventName: 'chat-message', playerId: e.playerId, createdAt: new Date(NOW.getTime() - e.minutesAgo * MIN).toISOString() }))
        .filter((e) => new Date(e.createdAt).getTime() > since),
    );
  });
}
function chattedAgo(t: ModuleTest, minutes: number) {
  chatEvents(t, [{ minutesAgo: minutes, playerId: 'some-player' }]);
}
function spawnOut(t: ModuleTest, name = 'Puddle Pup', rarity = 'Common', minutesLeft = 3) {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  insert(t, 'critterspawn', {
    id: 'spawn-1',
    key,
    name,
    rarity,
    spawnedAt: new Date(NOW.getTime() - MIN).toISOString(),
    expiresAt: new Date(NOW.getTime() + minutesLeft * MIN).toISOString(),
  });
}
const line = (s: string) => ({ chatMessage: s });
const httpError = (status?: number) => Object.assign(new Error(status ? `HTTP ${status}` : 'timeout of 10000ms exceeded'), status ? { response: { status } } : {});

const tests = [
  // ---------------- spawning ----------------
  createModuleTest({
    name: 'No spawn without recent chat',
    module: MODULE,
    now: NOW,
    random: 0,
    setup: function () {
      chatEvents(this, [{ minutesAgo: 20, playerId: 'some-player' }]);
    },
    test: async function () {
      const r = await this.runCronJob('spawnTick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.messages).to.have.length(0);
      expect(read(this, 'critterspawn')).to.be.undefined;
    },
  }),

  createModuleTest({
    name: 'Recent player chat: the cron spawns and announces a critter',
    module: MODULE,
    now: NOW,
    random: 0,
    setup: function () {
      chattedAgo(this, 2);
    },
    test: async function () {
      const r = await this.runCronJob('spawnTick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      const search = this.client.stubs.event.eventControllerSearch?.firstCall.args[0] as Record<string, any>;
      expect(search.filters).to.deep.equal({ eventName: ['chat-message'], gameserverId: [this.gameServerId] });
      expect(search.greaterThan.createdAt).to.equal(new Date(NOW.getTime() - 15 * MIN).toISOString());
      expect(broadcasts(this)).to.deep.equal(['A wild Puddle Pup (Common) appeared! Type /catch Puddle Pup to catch it.']);
      const spawn = read(this, 'critterspawn');
      expect(spawn).to.include({ key: 'puddlepup', name: 'Puddle Pup', rarity: 'Common' });
      expect(new Date(spawn.expiresAt).getTime() - NOW.getTime()).to.equal(4 * MIN);
      expect(read(this, 'critterdex')).to.deep.equal({ puddlepup: { name: 'Puddle Pup', rarity: 'Common' } });
    },
  }),

  createModuleTest({
    name: 'Server messages without a player do not count as chat',
    module: MODULE,
    now: NOW,
    random: 0,
    setup: function () {
      chatEvents(this, [{ minutesAgo: 1 }]);
    },
    test: async function () {
      const r = await this.runCronJob('spawnTick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(read(this, 'critterspawn')).to.be.undefined;
    },
  }),

  createModuleTest({
    name: 'Event log unreadable: assume chat is active and still spawn',
    module: MODULE,
    now: NOW,
    random: 0,
    setup: function () {
      this.client.stubs.event.eventControllerSearch?.rejects(new Error('403 forbidden'));
    },
    test: async function () {
      const r = await this.runCronJob('spawnTick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(read(this, 'critterspawn')?.name).to.equal('Puddle Pup');
    },
  }),

  createModuleTest({
    name: 'Two overlapping spawn checks in the same tick spawn only one critter',
    module: MODULE,
    now: NOW,
    random: 0,
    userConfig: { requireRecentChat: false },
    test: async function () {
      const results = await Promise.all([this.runCronJob('spawnTick'), this.runCronJob('spawnTick')]);
      expect(results.every((r) => r.success), JSON.stringify(results.map((r) => r.logs))).to.be.true;
      expect(rows(this, 'critterspawn')).to.have.length(1);
      expect(broadcasts(this)).to.have.length(1);
    },
  }),

  createModuleTest({
    name: 'Expired critter that was just caught: no ran-away message, no double ending',
    module: MODULE,
    now: NOW,
    random: 0.99,
    userConfig: { requireRecentChat: false, spawnChancePercent: 0 },
    setup: function () {
      spawnOut(this, 'Moon Moth', 'Rare', -1);
      // A catch that started before expiry already took the claim gate.
      insert(this, 'critterclaim:spawn-1', 1);
    },
    test: async function () {
      const r = await this.runCronJob('spawnTick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(broadcasts(this)).to.deep.equal([]);
      expect(read(this, 'critterspawn')).to.be.undefined;
    },
  }),

  createModuleTest({
    name: 'A critter that ran away cannot be caught by a late catch',
    module: MODULE,
    now: NOW,
    random: 0.99,
    permissions: [PLAY],
    userConfig: { requireRecentChat: false, spawnChancePercent: 0 },
    setup: function () {
      spawnOut(this, 'Puddle Pup', 'Common', -1);
    },
    test: async function () {
      const r = await this.runCronJob('spawnTick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(broadcasts(this)).to.deep.equal(['The wild Puddle Pup got bored and ran away.']);
      // The claim gate is now taken: a catch that read the spawn before it ended still loses.
      expect(read(this, 'critterclaim:spawn-1')).to.equal(1);
      spawnOut(this, 'Puddle Pup', 'Common', 3);
      const late = await this.runCommand('catch', { name: 'puddle' }, line('/catch puddle pup'));
      expect(this.userError(late)).to.equal('Too slow! The Puddle Pup is already gone.');
      expect(countOf(this, this.player.id, 'puddlepup')).to.be.undefined;
    },
  }),

  createModuleTest({
    name: 'Spawn roll can miss',
    module: MODULE,
    now: NOW,
    random: 0.5,
    userConfig: { spawnChancePercent: 40 },
    setup: function () {
      chattedAgo(this, 2);
    },
    test: async function () {
      const r = await this.runCronJob('spawnTick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.messages).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'Too few players online: no spawn',
    module: MODULE,
    now: NOW,
    random: 0,
    userConfig: { minOnlinePlayers: 2 },
    setup: function () {
      chattedAgo(this, 2);
    },
    test: async function () {
      await this.runCronJob('spawnTick');
      expect(this.messages).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'requireRecentChat off: spawns in a quiet chat',
    module: MODULE,
    now: NOW,
    random: 0,
    userConfig: { requireRecentChat: false },
    test: async function () {
      await this.runCronJob('spawnTick');
      expect(read(this, 'critterspawn')?.name).to.equal('Puddle Pup');
    },
  }),

  createModuleTest({
    name: 'A live critter blocks a new spawn; an expired one runs away first',
    module: MODULE,
    now: NOW,
    random: 0,
    setup: function () {
      chattedAgo(this, 2);
      spawnOut(this, 'Moon Moth', 'Rare', -1);
    },
    test: async function () {
      const r = await this.runCronJob('spawnTick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(broadcasts(this)).to.deep.equal([
        'The wild Moon Moth got bored and ran away.',
        'A wild Puddle Pup (Common) appeared! Type /catch Puddle Pup to catch it.',
      ]);
      // Now a live one is out: the next tick does nothing.
      // (Clear the tick gate so the second run is a fresh tick.)
      for (const r of this.variables.all.filter((v) => v.key.startsWith('crittertick:'))) this.variables.delete(r.id, NOW);
      const again = await this.runCronJob('spawnTick');
      expect(again.success).to.be.true;
      expect(broadcasts(this)).to.have.length(2);
    },
  }),

  createModuleTest({
    name: 'Rarity weights pick the rarity, then a critter of that rarity',
    module: MODULE,
    now: NOW,
    // chance roll, rarity roll 0.999 -> Legendary, critter index 0.99 -> 2nd legendary
    random: [0, 0.999, 0.99, 0.1],
    userConfig: { requireRecentChat: false },
    test: async function () {
      await this.runCronJob('spawnTick');
      expect(read(this, 'critterspawn')).to.include({ name: 'Cosmic Capybara', rarity: 'Legendary' });
    },
  }),

  // ---------------- seasonal ----------------
  createModuleTest({
    name: 'Christmas: the Winter Holidays set is boosted in December',
    module: MODULE,
    now: new Date('2026-12-10T12:00:00.000Z'),
    // chance roll, boost roll (< 40 -> seasonal pool), rarity roll -> Common, index 0
    random: [0, 0.1, 0, 0, 0.5],
    userConfig: { requireRecentChat: false },
    test: async function () {
      await this.runCronJob('spawnTick');
      expect(read(this, 'critterspawn')).to.include({ name: 'Snow Sprite', rarity: 'Common' });
    },
  }),

  createModuleTest({
    name: 'Seasonal ranges may wrap the new year; out of season they never spawn',
    module: MODULE,
    now: new Date('2027-01-03T12:00:00.000Z'),
    random: [0, 0.9, 0, 0, 0.5],
    userConfig: {
      requireRecentChat: false,
      critters: [],
      seasonalSets: [{ name: 'New Year', from: '12-28', to: '01-05', boostPercent: 0, critters: [{ name: 'Firework Ferret', rarity: 'Rare' }] }],
    },
    test: async function () {
      const r = await this.runCronJob('spawnTick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(read(this, 'critterspawn')?.name).to.equal('Firework Ferret');
    },
  }),

  createModuleTest({
    name: 'Out of season with only seasonal critters: nothing to spawn',
    module: MODULE,
    now: NOW,
    random: 0,
    userConfig: {
      requireRecentChat: false,
      critters: [],
      seasonalSets: [{ name: 'New Year', from: '12-28', to: '01-05', critters: [{ name: 'Firework Ferret', rarity: 'Rare' }] }],
    },
    test: async function () {
      const r = await this.runCronJob('spawnTick');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(read(this, 'critterspawn')).to.be.undefined;
    },
  }),

  // ---------------- catching ----------------
  createModuleTest({
    name: 'Catching with the full name (any case/spacing) keeps the critter and announces it',
    module: MODULE,
    now: NOW,
    permissions: [PLAY],
    player: { name: 'Limon' },
    setup: function () {
      spawnOut(this);
    },
    test: async function () {
      const r = await this.runCommand('catch', { name: 'puddle' }, line('/catch PUDDLE   pup'));
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(countOf(this, this.player.id, 'puddlepup')).to.equal(1);
      expect(broadcasts(this)).to.deep.equal(['Limon caught the wild Puddle Pup (Common)!']);
      expect(this.pms()).to.deep.equal(['You now have 1x Puddle Pup. See them with /critters.']);
      expect(read(this, 'critterspawn')).to.be.undefined;
      const late = await this.runCommand('catch', { name: 'puddle' }, line('/catch puddle pup'));
      expect(this.userError(late)).to.equal('There is no wild critter around right now.');
      expect(countOf(this, this.player.id, 'puddlepup')).to.equal(1);
    },
  }),

  createModuleTest({
    name: 'Wrong name: no penalty, but a guess cooldown',
    module: MODULE,
    now: NOW,
    permissions: [PLAY],
    userConfig: { guessCooldownSeconds: 10 },
    setup: function () {
      spawnOut(this);
    },
    test: async function () {
      const wrong = await this.runCommand('catch', { name: 'dust' }, line('/catch dust bunny'));
      expect(this.userError(wrong)).to.equal('That is not its name. You can guess again in 10s.');
      const spam = await this.runCommand('catch', { name: 'puddle' }, line('/catch puddle pup'));
      expect(this.userError(spam)).to.equal('Slow down! You can guess again in 10s.');
      expect(countOf(this, this.player.id, 'puddlepup')).to.be.undefined;
      expect(read(this, 'critterspawn')?.id).to.equal('spawn-1');
    },
  }),

  createModuleTest({
    name: 'Two players catching at the same moment: exactly one winner',
    module: MODULE,
    now: NOW,
    permissions: [PLAY],
    player: { name: 'Alice' },
    otherPlayers: [{ name: 'Bob', permissions: [PLAY] }],
    setup: function () {
      spawnOut(this);
    },
    test: async function () {
      const alice = me(this);
      const bob = this.otherPlayers[0];
      const a = this.runCommand('catch', { name: 'puddle' }, line('/catch puddle pup'));
      actAs(this, bob);
      const b = this.runCommand('catch', { name: 'puddle' }, line('/catch puddle pup'));
      const results = await Promise.all([a, b]);
      expect(results.filter((r) => r.success)).to.have.length(1);
      const loser = results.find((r) => !r.success)!;
      expect(this.userError(loser)).to.be.oneOf([
        'Too slow! The Puddle Pup is already gone.',
        'There is no wild critter around right now.',
      ]);
      const total = (countOf(this, alice.player.id, 'puddlepup') ?? 0) + (countOf(this, bob.player.id, 'puddlepup') ?? 0);
      expect(total).to.equal(1);
      expect(broadcasts(this).filter((m) => m.includes('caught'))).to.have.length(1);
    },
  }),

  createModuleTest({
    name: 'Expired critter cannot be caught',
    module: MODULE,
    now: NOW,
    permissions: [PLAY],
    setup: function () {
      spawnOut(this, 'Puddle Pup', 'Common', -1);
    },
    test: async function () {
      const r = await this.runCommand('catch', { name: 'puddle' }, line('/catch puddle pup'));
      expect(this.userError(r)).to.equal('Too late, the wild Puddle Pup ran away.');
      expect(countOf(this, this.player.id, 'puddlepup')).to.be.undefined;
    },
  }),

  createModuleTest({
    name: 'Catch needs the play permission',
    module: MODULE,
    now: NOW,
    permissions: [],
    setup: function () {
      spawnOut(this);
    },
    test: async function () {
      const r = await this.runCommand('catch', { name: 'puddle' }, line('/catch puddle pup'));
      expect(this.userError(r)).to.equal('You are not allowed to catch critters.');
    },
  }),

  // ---------------- selling ----------------
  createModuleTest({
    name: 'Selling removes one critter and pays its rarity value',
    module: MODULE,
    now: NOW,
    settings: ECONOMY_ON,
    permissions: [PLAY],
    currency: 0,
    setup: function () {
      setCount(this, this.player.id, 'moonmoth', 2);
    },
    test: async function () {
      const r = await this.runCommand('sellcritter', { name: 'moon' }, line('/sellcritter moon moth'));
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.player.id)).to.equal(75);
      expect(countOf(this, this.player.id, 'moonmoth')).to.equal(1);
      expect(this.pms()).to.deep.equal(['You sold a Moon Moth for 75 test coin. You have 1 left.']);
    },
  }),

  createModuleTest({
    name: 'Two parallel sells of the last critter pay only once',
    module: MODULE,
    now: NOW,
    settings: ECONOMY_ON,
    permissions: [PLAY],
    currency: 0,
    setup: function () {
      setCount(this, this.player.id, 'moonmoth', 1);
    },
    test: async function () {
      const results = await Promise.all([
        this.runCommand('sellcritter', { name: 'moon' }, line('/sellcritter moon moth')),
        this.runCommand('sellcritter', { name: 'moon' }, line('/sellcritter moon moth')),
        this.runCommand('sellcritter', { name: 'moon' }, line('/sellcritter moon moth')),
      ]);
      expect(results.filter((r) => r.success)).to.have.length(1);
      expect(this.currency.balanceOf(this.player.id)).to.equal(75);
      expect(countOf(this, this.player.id, 'moonmoth')).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'Selling a critter you do not own: refused, nothing changes',
    module: MODULE,
    now: NOW,
    settings: ECONOMY_ON,
    permissions: [PLAY],
    currency: 0,
    test: async function () {
      const r = await this.runCommand('sellcritter', { name: 'pixel' }, line('/sellcritter pixel dragon'));
      expect(this.userError(r)).to.equal('You do not have a Pixel Dragon. See your critters with /critters.');
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
      expect(rows(this, 'crittercount:pixeldragon')).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'Selling needs the economy',
    module: MODULE,
    now: NOW,
    permissions: [PLAY],
    setup: function () {
      setCount(this, this.player.id, 'moonmoth', 1);
    },
    test: async function () {
      const r = await this.runCommand('sellcritter', { name: 'moon' }, line('/sellcritter moon moth'));
      expect(this.userError(r)).to.equal('The economy is turned off on this server, so critters cannot be sold.');
      expect(countOf(this, this.player.id, 'moonmoth')).to.equal(1);
    },
  }),

  createModuleTest({
    name: 'Rarity with sell value 0 cannot be sold',
    module: MODULE,
    now: NOW,
    settings: ECONOMY_ON,
    permissions: [PLAY],
    currency: 0,
    userConfig: { rarities: [{ name: 'Rare', weight: 1, sellValue: 0 }], critters: [{ name: 'Moon Moth', rarity: 'Rare' }] },
    setup: function () {
      setCount(this, this.player.id, 'moonmoth', 1);
    },
    test: async function () {
      const r = await this.runCommand('sellcritter', { name: 'moon' }, line('/sellcritter moon moth'));
      expect(this.userError(r)).to.equal('Moon Moth has no sell value on this server.');
      expect(countOf(this, this.player.id, 'moonmoth')).to.equal(1);
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'Fractional sell values round down, never up',
    module: MODULE,
    now: NOW,
    settings: ECONOMY_ON,
    permissions: [PLAY],
    currency: 0,
    // Negative or non-number sell values are rejected by the config schema before they reach the code.
    userConfig: { rarities: [{ name: 'Odd', weight: 1, sellValue: 9.9 }], critters: [{ name: 'Odd Otter', rarity: 'Odd' }] },
    setup: function () {
      setCount(this, this.player.id, 'oddotter', 1);
    },
    test: async function () {
      const odd = await this.runCommand('sellcritter', { name: 'odd' }, line('/sellcritter odd otter'));
      expect(odd.success, JSON.stringify(odd.logs)).to.be.true;
      expect(this.currency.balanceOf(this.player.id)).to.equal(9);
      expect(countOf(this, this.player.id, 'oddotter')).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'VIP sell bonus from the permission count, capped at +100%',
    module: MODULE,
    now: NOW,
    settings: ECONOMY_ON,
    permissions: [PLAY, bonus(500)],
    currency: 0,
    setup: function () {
      setCount(this, this.player.id, 'moonmoth', 1);
    },
    test: async function () {
      const r = await this.runCommand('sellcritter', { name: 'moon' }, line('/sellcritter moon moth'));
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.player.id)).to.equal(150);
      expect(this.pms()).to.deep.equal(['You sold a Moon Moth for 150 test coin (incl. 100% bonus). You have 0 left.']);
    },
  }),

  createModuleTest({
    name: 'Payment clearly refused (4xx) gives the critter back',
    module: MODULE,
    now: NOW,
    settings: ECONOMY_ON,
    permissions: [PLAY],
    currency: 0,
    setup: function () {
      setCount(this, this.player.id, 'moonmoth', 1);
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.rejects(httpError(400));
    },
    test: async function () {
      const r = await this.runCommand('sellcritter', { name: 'moon' }, line('/sellcritter moon moth'));
      expect(this.userError(r)).to.equal('Selling failed, you keep your critter. Please try again later.');
      expect(countOf(this, this.player.id, 'moonmoth')).to.equal(1);
      expect(this.currency.balanceOf(this.player.id)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'Payment with an unclear result (timeout): critter is not given back, no double value',
    module: MODULE,
    now: NOW,
    settings: ECONOMY_ON,
    permissions: [PLAY],
    currency: 0,
    setup: function () {
      setCount(this, this.player.id, 'moonmoth', 1);
      // The server may have added the coins before the client gave up.
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.rejects(httpError());
    },
    test: async function () {
      const r = await this.runCommand('sellcritter', { name: 'moon' }, line('/sellcritter moon moth'));
      expect(this.userError(r)).to.equal('Selling may not have gone through. If you did not get 75 test coin, ask an admin.');
      expect(countOf(this, this.player.id, 'moonmoth')).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'Catch store times out: the claim gate stays shut, nobody else can win it',
    module: MODULE,
    now: NOW,
    permissions: [PLAY],
    setup: function () {
      spawnOut(this);
      this.client.stubs.variable.variableControllerIncrement!.callsFake(async (input: any) => {
        if (String(input?.key).startsWith('crittercount:')) throw httpError();
        return { data: { data: this.variables.increment(input, NOW) } } as any;
      });
    },
    test: async function () {
      const r = await this.runCommand('catch', { name: 'puddle' }, line('/catch puddle pup'));
      expect(this.userError(r)).to.equal('Something went wrong while catching the Puddle Pup. If it is not in your /critters, ask an admin.');
      expect(read(this, 'critterclaim:spawn-1')).to.equal(1);
    },
  }),

  createModuleTest({
    name: 'A spawn in progress (cron or admin) blocks a second one at the same moment',
    module: MODULE,
    now: NOW,
    random: 0,
    permissions: [ADMIN],
    userConfig: { requireRecentChat: false },
    setup: function () {
      // The other spawn took the shared lock but has not written its spawn row yet.
      insert(this, 'critterspawnlock', 1, { expiresAt: new Date(NOW.getTime() + 20_000).toISOString() });
    },
    test: async function () {
      const admin = await this.runCommand('critterspawn', { name: 'moon' }, line('/critterspawn moon moth'));
      expect(this.userError(admin)).to.equal('A critter is being spawned right now. Try again in a moment.');
      const cron = await this.runCronJob('spawnTick');
      expect(cron.success, JSON.stringify(cron.logs)).to.be.true;
      expect(read(this, 'critterspawn')).to.be.undefined;
      expect(broadcasts(this)).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'Emoji and line breaks in config names never reach chat',
    module: MODULE,
    now: NOW,
    permissions: [ADMIN],
    userConfig: {
      rarities: [{ name: 'Shiny \u2728', weight: 1, sellValue: 5 }],
      critters: [{ name: 'Frost \u{1F98C}\nDeer', rarity: 'Shiny \u2728' }],
    },
    test: async function () {
      const r = await this.runCommand('critterspawn', { name: 'frost' }, line('/critterspawn frost deer'));
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(broadcasts(this)).to.deep.equal(['A wild Frost Deer (Shiny) appeared! Type /catch Frost Deer to catch it.']);
    },
  }),

  createModuleTest({
    name: 'A critter named Random can be spawned by name',
    module: MODULE,
    now: NOW,
    permissions: [ADMIN],
    userConfig: { critters: [{ name: 'Random', rarity: 'Rare' }, { name: 'Moon Moth', rarity: 'Rare' }] },
    test: async function () {
      const r = await this.runCommand('critterspawn', { name: 'random' }, line('/critterspawn random'));
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(read(this, 'critterspawn')).to.include({ name: 'Random' });
    },
  }),

  createModuleTest({
    name: 'Critter removed from the config still sells via the dex',
    module: MODULE,
    now: NOW,
    settings: ECONOMY_ON,
    permissions: [PLAY],
    currency: 0,
    setup: function () {
      insert(this, 'critterdex', { oldcritter: { name: 'Old Critter', rarity: 'Epic' } });
      setCount(this, this.player.id, 'oldcritter', 1);
    },
    test: async function () {
      const r = await this.runCommand('sellcritter', { name: 'old' }, line('/sellcritter old critter'));
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.player.id)).to.equal(200);
    },
  }),

  // ---------------- collection / leaderboard ----------------
  createModuleTest({
    name: 'critters lists the collection with value',
    module: MODULE,
    now: NOW,
    permissions: [PLAY],
    setup: function () {
      setCount(this, this.player.id, 'puddlepup', 3);
      setCount(this, this.player.id, 'pixeldragon', 1);
      setCount(this, this.player.id, 'moonmoth', 0);
    },
    test: async function () {
      const r = await this.runCommand('critters');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'Your critters: 2 kinds, 4 total, worth 1030 test coin.',
        'Puddle Pup x3 (Common), Pixel Dragon x1 (Legendary)',
      ]);
    },
  }),

  createModuleTest({
    name: 'critters with an empty collection',
    module: MODULE,
    now: NOW,
    permissions: [PLAY],
    test: async function () {
      await this.runCommand('critters');
      expect(this.pms()).to.deep.equal(['You have no critters yet. When a wild one appears, type /catch <name>.']);
    },
  }),

  createModuleTest({
    name: 'crittertop ranks by value, or by unique kinds',
    module: MODULE,
    now: NOW,
    permissions: [PLAY],
    player: { name: 'Alice' },
    otherPlayers: [{ name: 'Bob', permissions: [PLAY] }],
    setup: function () {
      const bob = this.otherPlayers[0];
      setCount(this, this.player.id, 'puddlepup', 3);
      setCount(this, this.player.id, 'dustbunny', 1);
      setCount(this, bob.player.id, 'moonmoth', 1);
    },
    test: async function () {
      const r = await this.runCommand('crittertop');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'Top critter collectors (collection value):',
        '1. Bob: 75 test coin (1 kinds)',
        '2. Alice: 40 test coin (2 kinds)',
      ]);
    },
  }),

  // ---------------- admin ----------------
  createModuleTest({
    name: 'critterspawn spawns a named critter, also out of season',
    module: MODULE,
    now: NOW,
    permissions: [ADMIN],
    test: async function () {
      const r = await this.runCommand('critterspawn', { name: 'snow' }, line('/critterspawn snow sprite'));
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(read(this, 'critterspawn')).to.include({ name: 'Snow Sprite', rarity: 'Common' });
      const again = await this.runCommand('critterspawn', { name: 'random' }, line('/critterspawn'));
      expect(this.userError(again)).to.equal('A wild Snow Sprite is already out. Wait until it is caught or runs away.');
    },
  }),

  createModuleTest({
    name: 'critterspawn needs the admin permission',
    module: MODULE,
    now: NOW,
    permissions: [PLAY],
    test: async function () {
      const r = await this.runCommand('critterspawn', { name: 'random' }, line('/critterspawn'));
      expect(this.userError(r)).to.equal('You do not have permission to spawn critters.');
    },
  }),
];

describe(group, function () {
  tests.forEach((test) => {
    test.run();
  });
});
