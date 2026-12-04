import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const ECONOMY_ON = { economyEnabled: 'true', commandPrefix: '/' };
const USE = [{ permission: 'IDLE_BUSINESS_USE' }];
const NOW = new Date('2026-12-04T12:00:00.000Z');

function ownedOf(t: ModuleTest, playerId: string) {
  const rows = t.variables.all.filter((r) => r.key === 'ib_owned' && r.playerId === playerId && r.moduleId === t.moduleId);
  expect(rows.length).to.be.at.most(1);
  return rows[0] ? JSON.parse(rows[0].value) : null;
}

function pendingOf(t: ModuleTest, playerId: string) {
  const row = t.variables.all.find((r) => r.key === 'ib_pending' && r.playerId === playerId && r.moduleId === t.moduleId);
  return row ? Number(row.value) : 0;
}

function seedOwned(t: ModuleTest, playerId: string, businesses: Record<string, unknown>, name = 'Tester') {
  t.variables.insert({
    key: 'ib_owned',
    value: JSON.stringify({ name, businesses }),
    gameServerId: t.gameServerId,
    moduleId: t.moduleId,
    playerId,
  });
}

function seedPending(t: ModuleTest, playerId: string, amount: number) {
  t.variables.insert({ key: 'ib_pending', value: String(amount), gameServerId: t.gameServerId, moduleId: t.moduleId, playerId });
}

/** A clear API refusal (4xx): nothing happened, so undoing is safe. */
function refused(message = 'Request failed with status code 400') {
  return Object.assign(new Error(message), { response: { status: 400 } });
}

const LEMON = { 'lemonade stand': { name: 'Lemonade Stand', level: 1, invested: 500 } };

const tests = [
  // ---------------- businesses ----------------
  createModuleTest({
    name: 'businesses lists every type with price and income',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    test: async function () {
      const r = await this.runCommand('businesses');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'Businesses for sale (they earn every 10m while you are online):',
        '1. Lemonade Stand: 500 test coin, earns 10 per level, max level 10',
        '2. Scrap Yard: 2,000 test coin, earns 45 per level, max level 10',
        '3. Trading Post: 7,500 test coin, earns 180 per level, max level 10',
        '4. Bunker Bar: 25,000 test coin, earns 650 per level, max level 10',
        'Buy one with /buybusiness <name or number>. Your businesses: /mybusiness',
      ]);
    },
  }),

  createModuleTest({
    name: 'commands need the IDLE_BUSINESS_USE permission',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: [],
    currency: 5000,
    test: async function () {
      const r = await this.runCommand('buybusiness', { business: 'Lemonade' }, { chatMessage: '/buybusiness Lemonade' });
      expect(this.userError(r)).to.equal('You do not have permission to run businesses on this server.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(5000);
    },
  }),

  createModuleTest({
    name: 'commands refuse when the economy is off',
    module: MODULE,
    settings: { economyEnabled: 'false' },
    permissions: USE,
    test: async function () {
      const r = await this.runCommand('collect');
      expect(this.userError(r)).to.equal('The economy is turned off on this server, so businesses are closed.');
    },
  }),

  // ---------------- buy ----------------
  createModuleTest({
    name: 'buybusiness reads a multi-word name from the chat line and charges first',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 30000,
    player: { name: 'Ann' },
    test: async function () {
      const r = await this.runCommand('buybusiness', { business: 'bunker' }, { chatMessage: '/buybusiness bunker bar' });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(5000);
      expect(ownedOf(this, this.pog.playerId)).to.deep.equal({
        name: 'Ann',
        businesses: { 'bunker bar': { name: 'Bunker Bar', level: 1, invested: 25000 } },
      });
      expect(this.pms()).to.deep.equal([
        'You bought a Bunker Bar for 25,000 test coin.',
        'It earns 650 test coin every 10m while you are online. Cash out with /collect',
      ]);
      expect(this.variables.all.find((v) => v.key === 'ib_lock')).to.equal(undefined);
    },
  }),

  createModuleTest({
    name: 'buybusiness accepts a list number',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 2000,
    test: async function () {
      const r = await this.runCommand('buybusiness', { business: '2' }, { chatMessage: '/buybusiness 2' });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(ownedOf(this, this.pog.playerId).businesses['scrap yard'].level).to.equal(1);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'buybusiness with too little money changes nothing',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 499,
    test: async function () {
      const r = await this.runCommand('buybusiness', { business: 'lemonade' }, { chatMessage: '/buybusiness lemonade' });
      expect(this.userError(r)).to.equal('You need 500 test coin. You have 499 test coin.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(499);
      expect(ownedOf(this, this.pog.playerId)).to.equal(null);
    },
  }),

  createModuleTest({
    name: 'buybusiness refuses an unknown or ambiguous name',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    userConfig: {
      businesses: [
        { name: 'Fish Shop', buyPrice: 10, incomePerInterval: 1 },
        { name: 'Fish Farm', buyPrice: 10, incomePerInterval: 1 },
      ],
    },
    currency: 100,
    test: async function () {
      const a = await this.runCommand('buybusiness', { business: 'fish' }, { chatMessage: '/buybusiness fish' });
      expect(this.userError(a)).to.equal('"fish" fits more than one: Fish Shop, Fish Farm. Type more of the name.');
      const b = await this.runCommand('buybusiness', { business: 'casino' }, { chatMessage: '/buybusiness casino' });
      expect(this.userError(b)).to.equal('There is no business called "casino". Type /businesses to see the list.');
      const c = await this.runCommand('buybusiness', { business: '-' });
      expect(this.userError(c)).to.equal('Name the business. Type /businesses to see the list.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(100);
    },
  }),

  createModuleTest({
    name: 'buybusiness refuses a business you already own, without charging',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 5000,
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
    },
    test: async function () {
      const r = await this.runCommand('buybusiness', { business: 'lemonade' }, { chatMessage: '/buybusiness lemonade stand' });
      expect(this.userError(r)).to.equal('You already own a Lemonade Stand. Make it earn more with /upgradebusiness Lemonade Stand');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(5000);
    },
  }),

  createModuleTest({
    name: 'two buys at once: only one goes through and is charged once',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 5000,
    test: async function () {
      const results = await Promise.all([
        this.runCommand('buybusiness', { business: 'lemonade' }, { chatMessage: '/buybusiness lemonade' }),
        this.runCommand('buybusiness', { business: 'lemonade' }, { chatMessage: '/buybusiness lemonade' }),
      ]);
      expect(results.filter((r) => r.success)).to.have.length(1);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(4500);
      expect(ownedOf(this, this.pog.playerId).businesses['lemonade stand'].invested).to.equal(500);
    },
  }),

  createModuleTest({
    name: 'buybusiness refunds when saving the business is refused',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 600,
    setup: function () {
      this.client.stubs.variable.variableControllerCreate!.rejects(refused());
    },
    test: async function () {
      const r = await this.runCommand('buybusiness', { business: 'lemonade' }, { chatMessage: '/buybusiness lemonade' });
      expect(this.userError(r)).to.equal('Buying failed. Your money was refunded, try again.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(600);
    },
  }),

  // ---------------- upgrade ----------------
  createModuleTest({
    name: 'upgradebusiness charges price x growth per level and raises the level',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 2000,
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
    },
    test: async function () {
      const r = await this.runCommand('upgradebusiness', { business: 'lemonade' }, { chatMessage: '/upgradebusiness lemonade stand' });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(1200);
      expect(ownedOf(this, this.pog.playerId).businesses['lemonade stand']).to.deep.equal({ name: 'Lemonade Stand', level: 2, invested: 1300 });
      expect(this.pms()).to.deep.equal([
        'Your Lemonade Stand is now level 2 for 800 test coin.',
        'It earns 20 test coin per round. Next upgrade: 1,280 test coin.',
      ]);
    },
  }),

  createModuleTest({
    name: 'upgradebusiness stops at the max level and when not owned',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 1e9,
    setup: function () {
      seedOwned(this, this.pog.playerId, { 'lemonade stand': { name: 'Lemonade Stand', level: 10, invested: 99999 } });
    },
    test: async function () {
      const a = await this.runCommand('upgradebusiness', { business: '1' }, { chatMessage: '/upgradebusiness 1' });
      expect(this.userError(a)).to.equal('Your Lemonade Stand is already at the max level (10).');
      const b = await this.runCommand('upgradebusiness', { business: 'scrap' }, { chatMessage: '/upgradebusiness scrap' });
      expect(this.userError(b)).to.equal('You do not own a Scrap Yard. Buy one with /buybusiness Scrap Yard');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(1e9);
    },
  }),

  createModuleTest({
    name: 'two upgrades at once are charged once',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 5000,
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
    },
    test: async function () {
      await Promise.all([
        this.runCommand('upgradebusiness', { business: 'lemonade' }, { chatMessage: '/upgradebusiness lemonade' }),
        this.runCommand('upgradebusiness', { business: 'lemonade' }, { chatMessage: '/upgradebusiness lemonade' }),
      ]);
      const level = ownedOf(this, this.pog.playerId).businesses['lemonade stand'].level;
      const invested = ownedOf(this, this.pog.playerId).businesses['lemonade stand'].invested;
      expect(5000 - this.currency.balanceOf(this.pog.playerId)).to.equal(invested - 500);
      expect([2, 3]).to.include(level);
    },
  }),

  // ---------------- sell ----------------
  createModuleTest({
    name: 'sellbusiness without confirm only shows the price',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 0,
    setup: function () {
      seedOwned(this, this.pog.playerId, { 'lemonade stand': { name: 'Lemonade Stand', level: 2, invested: 1300 } });
    },
    test: async function () {
      const r = await this.runCommand('sellbusiness', { business: 'lemonade' }, { chatMessage: '/sellbusiness lemonade stand' });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'Selling your Lemonade Stand (level 2) pays you 650 test coin.',
        'To sell, type /sellbusiness Lemonade Stand confirm',
      ]);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
      expect(ownedOf(this, this.pog.playerId).businesses['lemonade stand'].level).to.equal(2);
    },
  }),

  createModuleTest({
    name: 'sellbusiness confirm removes it and pays the refund once, also in parallel',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 0,
    setup: function () {
      seedOwned(this, this.pog.playerId, { 'lemonade stand': { name: 'Lemonade Stand', level: 2, invested: 1300 } });
    },
    test: async function () {
      const results = await Promise.all([
        this.runCommand('sellbusiness', { business: 'lemonade' }, { chatMessage: '/sellbusiness lemonade stand confirm' }),
        this.runCommand('sellbusiness', { business: 'lemonade' }, { chatMessage: '/sellbusiness lemonade stand confirm' }),
      ]);
      expect(results.filter((r) => r.success)).to.have.length(1);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(650);
      expect(ownedOf(this, this.pog.playerId).businesses).to.deep.equal({});
    },
  }),

  createModuleTest({
    name: 'sellbusiness gives the business back when paying is refused',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 0,
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
    },
    test: async function () {
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.rejects(refused());
      const r = await this.runCommand('sellbusiness', { business: 'lemonade' }, { chatMessage: '/sellbusiness lemonade confirm' });
      expect(this.userError(r)).to.equal('Selling failed. You still own your business, try again later.');
      expect(ownedOf(this, this.pog.playerId).businesses['lemonade stand'].level).to.equal(1);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'a business removed from the config can still be sold',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 0,
    setup: function () {
      seedOwned(this, this.pog.playerId, { 'old mill': { name: 'Old Mill', level: 3, invested: 1000 } });
    },
    test: async function () {
      const r = await this.runCommand('sellbusiness', { business: 'old' }, { chatMessage: '/sellbusiness old mill yes' });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(500);
    },
  }),

  // ---------------- mybusiness ----------------
  createModuleTest({
    name: 'mybusiness shows levels, income, VIP bonus and uncollected',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: [{ permission: 'IDLE_BUSINESS_USE' }, { permission: 'IDLE_BUSINESS_VIP_BONUS', count: 50 }],
    setup: function () {
      seedOwned(this, this.pog.playerId, {
        'lemonade stand': { name: 'Lemonade Stand', level: 2, invested: 1300 },
        'old mill': { name: 'Old Mill', level: 1, invested: 100 },
      });
      seedPending(this, this.pog.playerId, 120);
    },
    test: async function () {
      const r = await this.runCommand('mybusiness');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'Your businesses earn 30 test coin every 10m online (VIP +50%):',
        '- Lemonade Stand: level 2/10, earns 20, upgrade 1,280 test coin',
        '- Old Mill: closed down, earns nothing. Sell it with /sellbusiness Old Mill',
        'Uncollected: 120 test coin of max 2,160 test coin. Type /collect',
      ]);
    },
  }),

  // ---------------- collect ----------------
  createModuleTest({
    name: 'collect pays the uncollected balance and zeroes it',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 10,
    setup: function () {
      seedPending(this, this.pog.playerId, 300);
    },
    test: async function () {
      const r = await this.runCommand('collect');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(310);
      expect(pendingOf(this, this.pog.playerId)).to.equal(0);
      expect(this.pms()).to.deep.equal(['You collected 300 test coin from your businesses.']);
      const again = await this.runCommand('collect');
      expect(this.userError(again)).to.equal('Nothing to collect yet. Your businesses earn while you are online.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(310);
    },
  }),

  createModuleTest({
    name: 'collect sent 3 times at once pays exactly once',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 0,
    setup: function () {
      seedPending(this, this.pog.playerId, 300);
    },
    test: async function () {
      const results = await Promise.all([this.runCommand('collect'), this.runCommand('collect'), this.runCommand('collect')]);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(300);
      expect(pendingOf(this, this.pog.playerId)).to.equal(0);
      expect(results.filter((r) => r.success).length).to.be.at.least(1);
    },
  }),

  createModuleTest({
    name: 'collect keeps the earnings when paying is refused',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 0,
    setup: function () {
      seedPending(this, this.pog.playerId, 300);
    },
    test: async function () {
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.rejects(refused());
      const r = await this.runCommand('collect');
      expect(this.userError(r)).to.equal('Paying out failed. Your earnings are kept, try again later.');
      expect(pendingOf(this, this.pog.playerId)).to.equal(300);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(0);
    },
  }),

  // ---------------- cron ----------------
  createModuleTest({
    name: 'earn pays online owners once per interval, not offline ones',
    module: MODULE,
    settings: ECONOMY_ON,
    now: NOW,
    permissions: [...USE, { permission: 'IDLE_BUSINESS_VIP_BONUS', count: 25 }],
    otherPlayers: [{ name: 'Offline', online: false }, { name: 'NoBiz' }],
    setup: function () {
      seedOwned(this, this.pog.playerId, {
        'lemonade stand': { name: 'Lemonade Stand', level: 2, invested: 1300 },
        'scrap yard': { name: 'Scrap Yard', level: 1, invested: 2000 },
      });
      seedOwned(this, this.otherPlayers[0].pog.playerId, LEMON, 'Offline');
    },
    test: async function () {
      const r = await this.runCronJob('earn');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      // (20 + 45) * 1.25 = 81.25 -> 81
      expect(pendingOf(this, this.pog.playerId)).to.equal(81);
      expect(pendingOf(this, this.otherPlayers[0].pog.playerId)).to.equal(0);
      expect(pendingOf(this, this.otherPlayers[1].pog.playerId)).to.equal(0);
      await Promise.all([this.runCronJob('earn'), this.runCronJob('earn')]);
      expect(pendingOf(this, this.pog.playerId)).to.equal(81);
      expect(this.pms()).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'earn stops at the cap and says so once',
    module: MODULE,
    settings: ECONOMY_ON,
    now: NOW,
    permissions: USE,
    userConfig: { maxUncollectedHours: 1 },
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
      // cap = 10 x 6 intervals = 60
      seedPending(this, this.pog.playerId, 55);
    },
    test: async function () {
      await this.runCronJob('earn');
      expect(pendingOf(this, this.pog.playerId)).to.equal(60);
      expect(this.pms()).to.deep.equal(['Your businesses are full with 60 test coin waiting. Type /collect']);
    },
  }),

  createModuleTest({
    name: 'earn does nothing when the economy is off',
    module: MODULE,
    settings: { economyEnabled: 'false' },
    now: NOW,
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
    },
    test: async function () {
      await this.runCronJob('earn');
      expect(pendingOf(this, this.pog.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'earn skips a player whose collect is running, and pays others',
    module: MODULE,
    settings: ECONOMY_ON,
    now: NOW,
    permissions: USE,
    otherPlayers: [{ name: 'Other' }],
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
      seedOwned(this, this.otherPlayers[0].pog.playerId, LEMON, 'Other');
      this.variables.insert({
        key: 'ib_lock',
        value: '1',
        expiresAt: new Date(NOW.getTime() + 30000).toISOString(),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
        playerId: this.pog.playerId,
      });
    },
    test: async function () {
      const r = await this.runCronJob('earn');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(pendingOf(this, this.pog.playerId)).to.equal(0);
      expect(pendingOf(this, this.otherPlayers[0].pog.playerId)).to.equal(10);
      // the busy player's lock is not touched
      expect(this.variables.all.filter((v) => v.key === 'ib_lock')).to.have.length(1);
    },
  }),

  createModuleTest({
    name: 'earn opens the interval again when listing players fails',
    module: MODULE,
    settings: ECONOMY_ON,
    now: NOW,
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
    },
    test: async function () {
      const search = this.client.stubs.playerOnGameserver.playerOnGameServerControllerSearch!;
      search.onFirstCall().rejects(new Error('down'));
      const failed = await this.runCronJob('earn');
      expect(failed.success).to.be.false;
      expect(this.variables.all.filter((v) => v.key.startsWith('ib_tick'))).to.have.length(0);
    },
  }),

  createModuleTest({
    name: 'earn adds nothing when the balance is already at the cap',
    module: MODULE,
    settings: ECONOMY_ON,
    now: NOW,
    permissions: USE,
    userConfig: { maxUncollectedHours: 1 },
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
      seedPending(this, this.pog.playerId, 60);
    },
    test: async function () {
      await this.runCronJob('earn');
      expect(pendingOf(this, this.pog.playerId)).to.equal(60);
      expect(this.pms()).to.deep.equal([]);
    },
  }),

  createModuleTest({
    name: 'upgradebusiness refunds when saving the new level is refused',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 1000,
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
      this.client.stubs.variable.variableControllerUpdate!.rejects(refused());
    },
    test: async function () {
      const r = await this.runCommand('upgradebusiness', { business: 'lemonade' }, { chatMessage: '/upgradebusiness lemonade' });
      expect(this.userError(r)).to.equal('Upgrading failed. Your money was refunded, try again.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(1000);
      expect(ownedOf(this, this.pog.playerId).businesses['lemonade stand'].level).to.equal(1);
    },
  }),

  createModuleTest({
    name: 'a business called Constructor can be bought (no prototype keys)',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 100,
    userConfig: { businesses: [{ name: 'Constructor', buyPrice: 10, incomePerInterval: 1 }] },
    test: async function () {
      const r = await this.runCommand('buybusiness', { business: 'constructor' }, { chatMessage: '/buybusiness constructor' });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(90);
    },
  }),

  createModuleTest({
    name: 'huge upgrade costs stay exact or stop at the max',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 0,
    userConfig: { businesses: [{ name: 'Mega', buyPrice: 500, incomePerInterval: 1, upgradeGrowthPercent: 135, maxLevel: 100 }] },
    setup: function () {
      seedOwned(this, this.pog.playerId, { mega: { name: 'Mega', level: 99, invested: 1 } });
    },
    test: async function () {
      const r = await this.runCommand('mybusiness');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()[1]).to.equal('- Mega: level 99/100, earns 99, max level');
    },
  }),

  // ---------------- tycoons ----------------
  createModuleTest({
    name: 'tycoons ranks players by total invested',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    userConfig: { leaderboardSize: 2 },
    otherPlayers: [{ name: 'Big' }, { name: 'Mid' }],
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON, 'Me');
      seedOwned(this, this.otherPlayers[0].pog.playerId, { 'bunker bar': { name: 'Bunker Bar', level: 1, invested: 25000 }, ...LEMON }, 'Big');
      seedOwned(this, this.otherPlayers[1].pog.playerId, { 'scrap yard': { name: 'Scrap Yard', level: 1, invested: 2000 } }, 'Mid');
    },
    test: async function () {
      const r = await this.runCommand('tycoons');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal([
        'Top tycoons (total invested in businesses):',
        '1. Big: 25,500 test coin, 2 businesses',
        '2. Mid: 2,000 test coin, 1 business',
        'You are #3 with 500 test coin.',
      ]);
    },
  }),

  createModuleTest({
    name: 'installs with an empty config',
    module: MODULE,
    settings: ECONOMY_ON,
    userConfig: {},
    permissions: USE,
    test: async function () {
      const r = await this.runCommand('mybusiness');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.pms()).to.deep.equal(['You own no businesses yet. Type /businesses to see what you can buy.']);
    },
  }),
  // ---------------- unclear API answers (timeouts): never undo, never pay twice ----------------
  createModuleTest({
    name: 'collect whose payout times out keeps the balance spent, so it cannot be collected twice',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 0,
    setup: function () {
      seedPending(this, this.pog.playerId, 300);
    },
    test: async function () {
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.rejects(new Error('timeout of 10000ms exceeded'));
      const r = await this.runCommand('collect');
      expect(this.userError(r)).to.equal('The payout did not finish cleanly. Check your wallet, if the money did not arrive tell an admin.');
      expect(pendingOf(this, this.pog.playerId)).to.equal(0);
      const again = await this.runCommand('collect');
      expect(this.userError(again)).to.equal('Nothing to collect yet. Your businesses earn while you are online.');
    },
  }),

  createModuleTest({
    name: 'sellbusiness whose refund times out keeps the business sold, so it cannot be sold twice',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 0,
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
    },
    test: async function () {
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.rejects(new Error('socket hang up'));
      const r = await this.runCommand('sellbusiness', { business: 'lemonade' }, { chatMessage: '/sellbusiness lemonade confirm' });
      expect(this.userError(r)).to.equal('The sale did not finish cleanly. Check your wallet, if the money did not arrive tell an admin.');
      expect(ownedOf(this, this.pog.playerId).businesses).to.deep.equal({});
    },
  }),

  createModuleTest({
    name: 'buybusiness whose save times out but landed counts as bought, no refund',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 600,
    test: async function () {
      const t = this;
      this.client.stubs.variable.variableControllerCreate!.callsFake(async (input) => {
        t.variables.insert({ key: input!.key, value: input!.value, gameServerId: input!.gameServerId, moduleId: input!.moduleId, playerId: input!.playerId });
        throw new Error('timeout of 10000ms exceeded');
      });
      const r = await this.runCommand('buybusiness', { business: 'lemonade' }, { chatMessage: '/buybusiness lemonade' });
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(100);
      expect(ownedOf(this, this.pog.playerId).businesses['lemonade stand'].level).to.equal(1);
    },
  }),

  createModuleTest({
    name: 'buybusiness whose save gives no clear answer does not refund (admin checks)',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 600,
    setup: function () {
      this.client.stubs.variable.variableControllerCreate!.rejects(new Error('Request failed with status code 502'));
    },
    test: async function () {
      const r = await this.runCommand('buybusiness', { business: 'lemonade' }, { chatMessage: '/buybusiness lemonade' });
      expect(this.userError(r)).to.equal('Buying did not finish cleanly. Check /mybusiness, if the Lemonade Stand is missing tell an admin.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(100);
      expect(r.logs.some((l) => String(l.msg).includes('CHECK BY HAND'))).to.be.true;
    },
  }),

  createModuleTest({
    name: 'upgradebusiness whose save gives no clear answer does not refund',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 1000,
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
      this.client.stubs.variable.variableControllerUpdate!.rejects(new Error('timeout of 10000ms exceeded'));
    },
    test: async function () {
      const r = await this.runCommand('upgradebusiness', { business: 'lemonade' }, { chatMessage: '/upgradebusiness lemonade' });
      expect(this.userError(r)).to.equal('Upgrading did not finish cleanly. Check /mybusiness, if the level did not go up tell an admin.');
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(200);
    },
  }),

  createModuleTest({
    name: 'a charge with no clear answer hands nothing out',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 600,
    setup: function () {
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerDeductCurrency!.rejects(new Error('timeout of 10000ms exceeded'));
    },
    test: async function () {
      const r = await this.runCommand('buybusiness', { business: 'lemonade' }, { chatMessage: '/buybusiness lemonade' });
      expect(this.userError(r)).to.equal('The payment did not finish cleanly, nothing was bought. If money left your wallet, tell an admin.');
      expect(ownedOf(this, this.pog.playerId)).to.equal(null);
    },
  }),

  // ---------------- locks ----------------
  createModuleTest({
    name: 'a lock left by a crashed run expires and does not block the player',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 0,
    setup: function () {
      seedPending(this, this.pog.playerId, 50);
      this.variables.insert({
        key: 'ib_lock',
        value: '1',
        expiresAt: new Date(Date.now() - 1000).toISOString(),
        gameServerId: this.gameServerId,
        moduleId: this.moduleId,
        playerId: this.pog.playerId,
      });
    },
    test: async function () {
      const r = await this.runCommand('collect');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(50);
    },
  }),

  // ---------------- cron extras ----------------
  createModuleTest({
    name: 'earn skips players without the play permission',
    module: MODULE,
    settings: ECONOMY_ON,
    now: NOW,
    permissions: [],
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
    },
    test: async function () {
      await this.runCronJob('earn');
      expect(pendingOf(this, this.pog.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'changing the interval does not pay the current round again',
    module: MODULE,
    settings: ECONOMY_ON,
    now: NOW,
    permissions: USE,
    userConfig: { incomeIntervalMinutes: 30 },
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
      // the 60-minute round starting at NOW was already paid
      this.variables.insert({ key: `ib_tick:${NOW.getTime() / 60000}`, value: '1', gameServerId: this.gameServerId, moduleId: this.moduleId });
    },
    test: async function () {
      await this.runCronJob('earn');
      expect(pendingOf(this, this.pog.playerId)).to.equal(0);
    },
  }),

  createModuleTest({
    name: 'earn pays many online owners in batches',
    module: MODULE,
    settings: ECONOMY_ON,
    now: NOW,
    permissions: USE,
    otherPlayers: Array.from({ length: 12 }, (_, i) => ({ name: `P${i}` })),
    setup: function () {
      seedOwned(this, this.pog.playerId, LEMON);
      for (const o of this.otherPlayers) seedOwned(this, o.pog.playerId, LEMON, o.player.name);
    },
    test: async function () {
      const r = await this.runCronJob('earn');
      expect(r.success, JSON.stringify(r.logs)).to.be.true;
      expect(pendingOf(this, this.pog.playerId)).to.equal(10);
      for (const o of this.otherPlayers) expect(pendingOf(this, o.pog.playerId)).to.equal(10);
    },
  }),

  // ---------------- names ----------------
  createModuleTest({
    name: 'sellbusiness: a name ending in "yes" shows the preview, "confirm" sells',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 0,
    userConfig: { businesses: [{ name: 'Oh Yes', buyPrice: 100, incomePerInterval: 1 }] },
    setup: function () {
      seedOwned(this, this.pog.playerId, { 'oh yes': { name: 'Oh Yes', level: 1, invested: 100 } });
    },
    test: async function () {
      const preview = await this.runCommand('sellbusiness', { business: 'oh' }, { chatMessage: '/sellbusiness oh yes' });
      expect(preview.success, JSON.stringify(preview.logs)).to.be.true;
      expect(ownedOf(this, this.pog.playerId).businesses['oh yes'].level).to.equal(1);
      const sell = await this.runCommand('sellbusiness', { business: 'oh' }, { chatMessage: '/sellbusiness oh yes confirm' });
      expect(sell.success, JSON.stringify(sell.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(50);
    },
  }),

  createModuleTest({
    name: 'business names in any script can be bought',
    module: MODULE,
    settings: ECONOMY_ON,
    permissions: USE,
    currency: 100,
    userConfig: { businesses: [{ name: 'Бар', buyPrice: 10, incomePerInterval: 1 }, { name: 'Café', buyPrice: 20, incomePerInterval: 1 }] },
    test: async function () {
      const a = await this.runCommand('buybusiness', { business: 'бар' }, { chatMessage: '/buybusiness бар' });
      expect(a.success, JSON.stringify(a.logs)).to.be.true;
      const b = await this.runCommand('buybusiness', { business: 'cafe' }, { chatMessage: '/buybusiness cafe' });
      expect(b.success, JSON.stringify(b.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(70);
    },
  }),
];


describe('idle-business', () => {
  for (const t of tests) t.run();
});
