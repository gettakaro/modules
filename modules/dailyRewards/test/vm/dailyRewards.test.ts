import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);

const group = 'dailyRewards suite (module-VM)';

const DAILY_KEY = 'daily_timestamp';
const STREAK_KEY = 'daily_streak';
const GATE_KEY = 'daily_claim_gate';
const BASE_REWARD = 100;
const START_BALANCE = 1000;
const GATE_MESSAGE = 'Your daily reward is already being claimed.';
const HOUR_MS = 60 * 60 * 1000;
// Not ROOT: under ROOT, checkPermission('DAILY_REWARD_MULTIPLIER') has no count and the reward is NaN.
const CLAIMER = [{ permission: 'DAILY_CLAIM' }];

function seedYesterdaysClaim(t: ModuleTest) {
  const scope = { gameServerId: t.gameServerId, playerId: t.pog.playerId, moduleId: t.moduleId };
  const lastClaim = JSON.stringify(new Date(Date.now() - 30 * HOUR_MS));
  t.variables.insert({ ...scope, key: DAILY_KEY, value: lastClaim });
  t.variables.insert({ ...scope, key: STREAK_KEY, value: JSON.stringify(1) });
  return lastClaim;
}

function rowFor(t: ModuleTest, key: string) {
  return t.variables.all.find((row) => row.key === key && row.playerId === t.pog.playerId);
}

const tests = [
  createModuleTest({
    name: 'A first /daily pays the base reward and sets a short-lived claim gate',
    module: MODULE,
    permissions: CLAIMER,
    currency: START_BALANCE,
    test: async function () {
      const result = await this.runCommand('daily');

      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(START_BALANCE + BASE_REWARD);
      const gate = rowFor(this, GATE_KEY);
      expect(gate?.value).to.equal('1');
      const ttl = new Date(gate?.expiresAt as unknown as string).getTime() - Date.now();
      expect(ttl).to.be.greaterThan(0).and.at.most(5 * 60 * 1000);
    },
  }),

  createModuleTest({
    name: 'A live claim gate refuses /daily without paying or touching the timestamp (GH #7488)',
    module: MODULE,
    permissions: CLAIMER,
    currency: START_BALANCE,
    test: async function () {
      const lastClaim = seedYesterdaysClaim(this);
      this.variables.insert({
        key: GATE_KEY,
        value: '1',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        gameServerId: this.gameServerId,
        playerId: this.pog.playerId,
        moduleId: this.moduleId,
      });

      const result = await this.runCommand('daily');

      expect(result.success).to.be.false;
      expect(this.userError(result)).to.equal(GATE_MESSAGE);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(START_BALANCE);
      expect(rowFor(this, DAILY_KEY)?.value).to.equal(lastClaim);
    },
  }),

  createModuleTest({
    name: "An expired claim gate from yesterday's claim does not block today's /daily",
    module: MODULE,
    permissions: CLAIMER,
    currency: START_BALANCE,
    test: async function () {
      seedYesterdaysClaim(this);
      this.variables.insert({
        key: GATE_KEY,
        value: '2',
        expiresAt: new Date(Date.now() - 29 * HOUR_MS).toISOString(),
        gameServerId: this.gameServerId,
        playerId: this.pog.playerId,
        moduleId: this.moduleId,
      });

      const result = await this.runCommand('daily');

      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(START_BALANCE + BASE_REWARD * 2);
      expect(rowFor(this, GATE_KEY)?.value).to.equal('1');
    },
  }),

  createModuleTest({
    name: 'Two simultaneous /daily claims pay once (GH #7488)',
    module: MODULE,
    permissions: CLAIMER,
    currency: START_BALANCE,
    test: async function () {
      seedYesterdaysClaim(this);

      const results = await Promise.all([this.runCommand('daily'), this.runCommand('daily')]);

      expect(results.filter((result) => result.success)).to.have.length(1);
      expect(results.map((result) => this.userError(result)).filter(Boolean)).to.deep.equal([GATE_MESSAGE]);
      expect(this.currency.balanceOf(this.pog.playerId)).to.equal(START_BALANCE + BASE_REWARD * 2); // day two of the streak
    },
  }),
];

describe(group, function () {
  tests.forEach((test) => {
    test.run();
  });
});
