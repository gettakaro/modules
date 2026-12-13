import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);

const group = 'hello-world greet (module-VM)';

const tests = [
  createModuleTest({
    name: '/greet without a name greets the player who sent it',
    module: MODULE,
    player: { name: 'Bob' },
    test: async function () {
      // No arguments: the harness applies the command's defaultValue, as Takaro does.
      const result = await this.runCommand('greet');

      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.messages.map((m) => m.message)).to.deep.equal(['Hello, Bob!']);
    },
  }),

  createModuleTest({
    name: '/greet <name> greets the given name',
    module: MODULE,
    player: { name: 'Bob' },
    test: async function () {
      const result = await this.runCommand('greet', { name: 'Alice' });

      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.messages.map((m) => m.message)).to.deep.equal(['Hello, Alice!']);
    },
  }),

  createModuleTest({
    name: '/greet World greets World, not the sender',
    module: MODULE,
    player: { name: 'Bob' },
    test: async function () {
      const result = await this.runCommand('greet', { name: 'World' });

      expect(result.success, JSON.stringify(result.logs)).to.be.true;
      expect(this.messages.map((m) => m.message)).to.deep.equal(['Hello, World!']);
    },
  }),
];

describe(group, function () {
  tests.forEach((test) => {
    test.run();
  });
});
