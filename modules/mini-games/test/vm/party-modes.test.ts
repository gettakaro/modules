import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, type ModuleTest } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const NOW = new Date('2026-12-10T12:00:00.000Z');
const SEC = 1000;
const iso = (offsetSec: number) => new Date(NOW.getTime() + offsetSec * SEC).toISOString();
const PLAY = { permission: 'MINIGAMES_PLAY' };
const MANAGE = { permission: 'MINIGAMES_MANAGE' };
const ROUND_KEY = 'minigames_active_round';
const ALL_PARTY_ON = { wordchain: true, counting: true, hotpotato: true };
const SETTINGS = { commandPrefix: '/', currencyName: 'Dukes' };

const BASE = {
  module: MODULE,
  now: NOW,
  settings: SETTINGS,
  permissions: [PLAY, MANAGE],
  player: { name: 'Ann' },
  currency: 0,
  otherPlayers: [
    { name: 'Bob', currency: 0, permissions: [PLAY] },
    { name: 'Cid', currency: 0, permissions: [PLAY] },
  ],
};

// The harness runs as one acting player; switch it to act as another one.
function actAs(t: any, who: { player: any; pog: any }) {
  t.ann ??= { player: t.context.player, pog: t.context.pog };
  t.context.player = who.player;
  t.context.pog = who.pog;
}
const ann = (t: any) => t.ann ?? { player: t.player, pog: t.pog };
const bob = (t: any) => t.otherPlayers[0];
const cid = (t: any) => t.otherPlayers[1];

function chat(t: any, who: any, msg: string) {
  actAs(t, who);
  return t.runHook('onChatMessage', { eventType: 'chat-message', eventData: { msg, channel: 'global' } });
}
function cmd(t: any, who: any, name: string, args: Record<string, unknown> = {}, line?: string) {
  actAs(t, who);
  return t.runCommand(name, args, line ? { chatMessage: line } : undefined);
}
async function ok(t: any, p: Promise<any>) {
  const r = await p;
  expect(r.success, `${t.userError(r) ?? JSON.stringify(r.logs)}`).to.be.true;
  return r;
}

const rows = (t: ModuleTest, key: string) => t.variables.all.filter((r) => r.key === key);
const round = (t: ModuleTest) => {
  const r = rows(t, ROUND_KEY)[0];
  return r ? JSON.parse(r.value) : null;
};
const broadcasts = (t: ModuleTest) => t.messages.filter((m: any) => m.recipientGameId === undefined).map((m) => m.message);
const stats = (t: ModuleTest, playerId: string) => {
  const r = rows(t, `minigames_stats:${playerId}`)[0];
  return r ? JSON.parse(r.value) : null;
};
const balance = (t: ModuleTest, who: any) => t.currency.balanceOf(who.player.id);

function seedRound(t: ModuleTest, value: Record<string, unknown>) {
  t.variables.insert({ key: ROUND_KEY, value: JSON.stringify(value), gameServerId: t.gameServerId, moduleId: t.moduleId });
}
function seedStats(t: ModuleTest, playerId: string, totalPoints: number) {
  t.variables.insert({
    key: `minigames_stats:${playerId}`,
    value: JSON.stringify({ totalPoints, gamesPlayed: 1, biggestScore: { points: 0, game: null, at: null }, perGame: {}, streaks: {} }),
    gameServerId: t.gameServerId,
    moduleId: t.moduleId,
  });
}

const partyBase = (game: string, extra: Record<string, unknown> = {}) => ({
  id: `r-${game}`,
  game,
  startedAt: iso(-30),
  hardEndAt: iso(600),
  idleSec: 60,
  lastMoveAt: iso(-5),
  step: 0,
  scores: {},
  lastPlayerId: null,
  lastPlayerName: null,
  ...extra,
});
const counting = (extra: Record<string, unknown> = {}) => partyBase('counting', { count: 0, countPoints: 2, ...extra });
const wordchain = (extra: Record<string, unknown> = {}) =>
  partyBase('wordchain', { words: ['tiger'], nextLetter: 'r', minLength: 3, wordPoints: 5, lastBonus: 25, useWordList: false, ...extra });
const potato = (t: any, extra: Record<string, unknown> = {}) =>
  partyBase('hotpotato', {
    holderId: ann(t).player.id,
    holderName: 'Ann',
    holderGameId: ann(t).pog.gameId,
    explodeAt: iso(60),
    hardEndAt: iso(60),
    passes: {},
    passPoints: 5,
    maxPaidPasses: 3,
    penalty: 30,
    ...extra,
  });

const tests = [
  // ---------------- config + upgrade ----------------
  createModuleTest({
    ...BASE,
    name: 'party modes are off by default and a 1.0.0 games config keeps them off',
    userConfig: { games: { wordle: true, hangman: true, hotcold: true, trivia: false, scramble: false, mathrace: false, reactionrace: false } },
    test: async function () {
      const r = await cmd(this, ann(this), 'minigamesfirenow', { game: 'counting' });
      expect(r.success).to.be.false;
      expect(this.userError(r)).to.equal('Game "counting" is disabled in config.');
      await ok(this, this.runCronJob('fireLiveRound'));
      expect(round(this)).to.equal(null);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'fire cron picks an enabled party mode and announces it without emoji or line breaks',
    userConfig: { games: { trivia: false, scramble: false, mathrace: false, reactionrace: false, counting: true } },
    test: async function () {
      await ok(this, this.runCronJob('fireLiveRound'));
      const r = round(this);
      expect(r.game).to.equal('counting');
      expect(r.count).to.equal(0);
      for (const m of broadcasts(this)) {
        expect(m).to.not.match(/\n/);
        expect(m).to.not.match(/[\u{1F300}-\u{1FAFF}]/u);
      }
      expect(broadcasts(this)[0]).to.match(/^COUNTING! Count up together/);
    },
  }),

  // ---------------- counting ----------------
  createModuleTest({
    ...BASE,
    name: 'counting: counts up, refuses twice in a row, wrong number breaks it and pays once with currency',
    userConfig: { games: ALL_PARTY_ON, pointsToCurrencyRate: 1 },
    test: async function () {
      seedRound(this, counting());
      await ok(this, chat(this, ann(this), '1'));
      await ok(this, chat(this, bob(this), '2'));
      await ok(this, chat(this, ann(this), '3'));
      await ok(this, chat(this, ann(this), '4')); // twice in a row: ignored
      expect(round(this).count).to.equal(3);
      expect(this.client.pmsTo(ann(this).pog.gameId)).to.deep.equal(['You counted the last number. Wait for someone else to count.']);
      await ok(this, chat(this, bob(this), 'hello there')); // normal chat: ignored
      await ok(this, chat(this, bob(this), '5')); // wrong: needed 4
      expect(round(this)).to.equal(null);
      expect(broadcasts(this)).to.include('COUNTING broken by Bob: typed 5, needed 4. The chain reached 3.');
      expect(broadcasts(this)).to.include('New server record: 3!');
      expect(broadcasts(this)).to.include('Points: Ann +4 (4 Dukes), Bob +2 (2 Dukes).');
      expect(balance(this, ann(this))).to.equal(4);
      expect(balance(this, bob(this))).to.equal(2);
      expect(JSON.parse(rows(this, 'minigames_counting_record')[0]!.value).count).to.equal(3);
      // A late number after the end does nothing.
      await ok(this, chat(this, cid(this), '4'));
      expect(balance(this, cid(this))).to.equal(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'counting: two players typing the same number at once count it once',
    userConfig: { games: ALL_PARTY_ON },
    test: async function () {
      seedRound(this, counting());
      const a = chat(this, ann(this), '1');
      const b = chat(this, bob(this), '1');
      await Promise.all([a, b]);
      const r = round(this);
      expect(r.count).to.equal(1);
      expect(r.step).to.equal(1);
      expect(Object.keys(r.scores)).to.have.length(1);
      // Party step locks are short-lived, so long rounds don't pile up lock variables.
      expect(rows(this, 'minigames_slot:r-counting:1')[0]!.expiresAt).to.equal(iso(900));
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'counting: the same number arriving just after it was counted is ignored, not a break',
    userConfig: { games: ALL_PARTY_ON },
    test: async function () {
      seedRound(this, counting());
      await ok(this, chat(this, ann(this), '1'));
      await ok(this, chat(this, bob(this), '1')); // lost the race by a moment
      const r = round(this);
      expect(r.count).to.equal(1);
      expect(r.step).to.equal(1);
      expect(broadcasts(this).filter((m) => m.startsWith('COUNTING broken'))).to.deep.equal([]);
      await ok(this, chat(this, bob(this), '2'));
      expect(round(this).count).to.equal(2);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'counting: idle round ends once even with two close crons at the same time, record kept if higher',
    userConfig: { games: ALL_PARTY_ON, pointsToCurrencyRate: 1 },
    setup: function () {
      this.variables.insert({ key: 'minigames_counting_record', value: JSON.stringify({ count: 50 }), gameServerId: this.gameServerId, moduleId: this.moduleId });
    },
    test: async function () {
      seedRound(this, counting({
        count: 2, step: 2, lastMoveAt: iso(-120), lastPlayerId: bob(this).player.id, lastPlayerName: 'Bob',
        scores: { [ann(this).player.id]: { name: 'Ann', points: 2, moves: 1 }, [bob(this).player.id]: { name: 'Bob', points: 2, moves: 1 } },
      }));
      await Promise.all([this.runCronJob('closeLiveRound'), this.runCronJob('closeLiveRound')]);
      expect(round(this)).to.equal(null);
      expect(balance(this, ann(this))).to.equal(2);
      expect(balance(this, bob(this))).to.equal(2);
      expect(broadcasts(this).filter((m) => m.startsWith('COUNTING over'))).to.deep.equal(['COUNTING over: the chain reached 2.']);
      expect(broadcasts(this)).to.include('Server record: 50.');
      expect(stats(this, ann(this).player.id).perGame.counting.points).to.equal(2);
    },
  }),

  // ---------------- word chain ----------------
  createModuleTest({
    ...BASE,
    name: 'word chain: valid words chain, repeats/short/twice-in-a-row refused, last word gets the bonus',
    userConfig: { games: ALL_PARTY_ON },
    test: async function () {
      seedRound(this, wordchain());
      await ok(this, chat(this, bob(this), 'rocket'));
      await ok(this, chat(this, bob(this), 'tent')); // Bob twice in a row
      await ok(this, chat(this, ann(this), 'hello')); // wrong letter: normal chat
      await ok(this, chat(this, ann(this), 'to')); // too short
      await ok(this, chat(this, ann(this), 'tiger')); // repeat of the start word
      await ok(this, chat(this, ann(this), 'Toast'));
      await ok(this, chat(this, bob(this), 'tent'));
      const r = round(this);
      expect(r.words).to.deep.equal(['tiger', 'rocket', 'toast', 'tent']);
      expect(r.nextLetter).to.equal('t');
      expect(this.client.pmsTo(bob(this).pog.gameId)).to.deep.equal(['You played the last word. Let someone else go next.']);
      expect(this.client.pmsTo(ann(this).pog.gameId)).to.deep.equal([
        'Words need at least 3 letters.',
        'TIGER was already used in this chain.',
      ]);
      // Nobody plays for a while: the cron ends it.
      const stored = rows(this, ROUND_KEY)[0]!;
      stored.value = JSON.stringify({ ...r, lastMoveAt: iso(-90) });
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(round(this)).to.equal(null);
      expect(broadcasts(this)).to.include('WORD CHAIN over: 3 words. Last word: TENT by Bob (+25 bonus).');
      expect(broadcasts(this)).to.include('Points: Bob +35, Ann +5.');
      expect(stats(this, bob(this).player.id).totalPoints).to.equal(35);
      expect(stats(this, ann(this).player.id).totalPoints).to.equal(5);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'word chain: a word after the idle deadline ends the chain instead of counting',
    userConfig: { games: ALL_PARTY_ON },
    test: async function () {
      seedRound(this, wordchain({ lastMoveAt: iso(-61) }));
      await ok(this, chat(this, bob(this), 'rocket'));
      expect(round(this)).to.equal(null);
      expect(broadcasts(this)).to.deep.equal(['WORD CHAIN over: nobody played a word.']);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'word chain: two valid words at the same moment, only one is taken',
    userConfig: { games: ALL_PARTY_ON },
    test: async function () {
      seedRound(this, wordchain());
      await Promise.all([chat(this, ann(this), 'river'), chat(this, bob(this), 'robot')]);
      const r = round(this);
      expect(r.words).to.have.length(2);
      expect(r.step).to.equal(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'word chain: word list mode refuses words not in the list',
    userConfig: { games: ALL_PARTY_ON },
    setup: function () {
      this.variables.insert({ key: 'minigames_content_wordlist', value: JSON.stringify({ words: ['rocket', 'tiger'] }), gameServerId: this.gameServerId, moduleId: this.moduleId });
    },
    test: async function () {
      seedRound(this, wordchain({ useWordList: true }));
      await ok(this, chat(this, ann(this), 'rrrr'));
      expect(round(this).words).to.deep.equal(['tiger']);
      expect(this.client.pmsTo(ann(this).pog.gameId)).to.deep.equal(["RRRR is not in this server's word list."]);
      await ok(this, chat(this, ann(this), 'rocket'));
      expect(round(this).words).to.deep.equal(['tiger', 'rocket']);
    },
  }),

  // ---------------- hot potato ----------------
  createModuleTest({
    ...BASE,
    name: 'hot potato: firenow picks a holder among eligible players',
    userConfig: { games: ALL_PARTY_ON },
    random: [0],
    test: async function () {
      await ok(this, cmd(this, ann(this), 'minigamesfirenow', { game: 'hotpotato' }));
      const r = round(this);
      expect(r.game).to.equal('hotpotato');
      expect(['Ann', 'Bob', 'Cid']).to.include(r.holderName);
      expect(r.explodeAt).to.equal(iso(45));
      expect(broadcasts(this)[1]).to.equal('Holder: pass it on with /potato <player>. Whoever holds it when it blows loses 30 points.');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'hot potato: passes by full name and partial name, bounce-back scores nothing, holder loses points at the boom',
    userConfig: { games: ALL_PARTY_ON, pointsToCurrencyRate: 1 },
    test: async function () {
      seedStats(this, cid(this).player.id, 100);
      seedRound(this, potato(this));
      await ok(this, cmd(this, ann(this), 'potato', { player: 'bo' }, '/potato bo'));
      expect(round(this).holderName).to.equal('Bob');
      await ok(this, cmd(this, bob(this), 'potato', { player: 'Ann' }, '/potato Ann')); // straight back: no points
      expect(this.client.pmsTo(bob(this).pog.gameId)).to.deep.equal(['Passing it straight back scores no points.']);
      await ok(this, cmd(this, ann(this), 'potato', { player: 'Cid' }, '/potato Cid'));
      const r0 = round(this);
      expect(r0.holderName).to.equal('Cid');
      expect(r0.scores[ann(this).player.id].points).to.equal(10);
      expect(r0.scores[bob(this).player.id]).to.equal(undefined);

      // Not the holder.
      const notHolder = await cmd(this, bob(this), 'potato', { player: 'Ann' }, '/potato Ann');
      expect(this.userError(notHolder)).to.equal("You don't hold the potato, Cid does.");

      // The fuse runs out: the cron blows it up once.
      const stored = rows(this, ROUND_KEY)[0]!;
      stored.value = JSON.stringify({ ...r0, explodeAt: iso(-1), hardEndAt: iso(-1) });
      await Promise.all([this.runCronJob('closeLiveRound'), this.runCronJob('closeLiveRound')]);
      expect(round(this)).to.equal(null);
      expect(broadcasts(this).filter((m) => m.startsWith('BOOM'))).to.deep.equal([
        "BOOM! The potato blew up in Cid's hands. Cid loses 30 points.",
      ]);
      expect(stats(this, cid(this).player.id).totalPoints).to.equal(70);
      expect(balance(this, cid(this))).to.equal(0); // currency is never taken
      expect(balance(this, ann(this))).to.equal(10);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'hot potato: names with spaces come from the full chat line',
    otherPlayers: [
      { name: 'Big Bob', currency: 0, permissions: [PLAY] },
      { name: 'Big Cid', currency: 0, permissions: [PLAY] },
    ],
    userConfig: { games: ALL_PARTY_ON },
    test: async function () {
      seedRound(this, potato(this));
      const amb = await cmd(this, ann(this), 'potato', { player: 'big' }, '/potato big');
      expect(this.userError(amb)).to.match(/^More than one player matches "big": Big (Bob, Big Cid|Cid, Big Bob)\. Please type more of the name\.$/);
      await ok(this, cmd(this, ann(this), 'potato', { player: 'big' }, '/potato big cid'));
      expect(round(this).holderName).to.equal('Big Cid');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'hot potato: two passes at once by the holder, only one goes through',
    userConfig: { games: ALL_PARTY_ON },
    test: async function () {
      seedRound(this, potato(this));
      const a = cmd(this, ann(this), 'potato', { player: 'Bob' }, '/potato Bob');
      const b = cmd(this, ann(this), 'potato', { player: 'Cid' }, '/potato Cid');
      const results = await Promise.all([a, b]);
      expect(results.filter((r) => r.success)).to.have.length(1);
      const r = round(this);
      expect(r.step).to.equal(1);
      expect(r.scores[ann(this).player.id].points).to.equal(5);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'hot potato: a pass after the fuse blows it up instead, and /potato alone shows the holder',
    userConfig: { games: ALL_PARTY_ON },
    test: async function () {
      seedStats(this, ann(this).player.id, 10);
      seedRound(this, potato(this));
      await ok(this, cmd(this, bob(this), 'potato', {}, '/potato'));
      expect(this.client.pmsTo(bob(this).pog.gameId)).to.deep.equal(['Ann holds the hot potato. The holder passes it with /potato <player>.']);
      const stored = rows(this, ROUND_KEY)[0]!;
      stored.value = JSON.stringify({ ...JSON.parse(stored.value), explodeAt: iso(0) });
      const late = await cmd(this, ann(this), 'potato', { player: 'Bob' }, '/potato Bob');
      expect(this.userError(late)).to.equal('Too late, the potato just blew up!');
      expect(round(this)).to.equal(null);
      expect(stats(this, ann(this).player.id).totalPoints).to.equal(0); // 10 points, never below 0
      expect(broadcasts(this)).to.include("BOOM! The potato blew up in Ann's hands. Ann loses 10 points.");
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'admin skip on a party round pays earned points, no bonus and no penalty',
    userConfig: { games: ALL_PARTY_ON },
    test: async function () {
      seedStats(this, bob(this).player.id, 100);
      seedRound(this, potato(this, {
        holderId: bob(this).player.id, holderName: 'Bob', step: 1,
        scores: { [ann(this).player.id]: { name: 'Ann', points: 5, moves: 1 } },
      }));
      await ok(this, cmd(this, ann(this), 'minigamesskiproundnow'));
      expect(round(this)).to.equal(null);
      expect(stats(this, bob(this).player.id).totalPoints).to.equal(100);
      expect(stats(this, ann(this).player.id).totalPoints).to.equal(5);
      expect(broadcasts(this)[0]).to.equal('HOT POTATO cancelled by an admin. Bob got lucky.');
    },
  }),

  // ---------------- classic rounds + money ----------------
  createModuleTest({
    ...BASE,
    name: 'classic: two correct /answer at once pay exactly one winner',
    userConfig: { pointsToCurrencyRate: 1 },
    test: async function () {
      seedRound(this, { id: 'm1', game: 'mathrace', prompt: '2 + 2', answer: 4, answerType: 'number', startedAt: iso(-5), expiresAt: iso(55) });
      const results = await Promise.all([
        cmd(this, ann(this), 'answer', { response: '4' }),
        cmd(this, bob(this), 'answer', { response: '4' }),
      ]);
      expect(results.filter((r) => r.success)).to.have.length(1);
      expect(this.userError(results.find((r) => !r.success)!)).to.equal('Too late, this round was just won or closed.');
      expect(balance(this, ann(this)) + balance(this, bob(this))).to.equal(40);
      expect(round(this)).to.equal(null);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'classic: a round from 1.0.0 (no id) still closes when it expires',
    test: async function () {
      seedRound(this, { game: 'scramble', prompt: 'OLHEL', answer: 'hello', answerType: 'text', startedAt: iso(-70), expiresAt: iso(-10) });
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(round(this)).to.equal(null);
      expect(broadcasts(this)[0]).to.match(/Nobody got it\. The answer was: hello\./);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a refused currency payout (4xx) is booked as owed and paid by the next close cron',
    userConfig: { games: ALL_PARTY_ON, pointsToCurrencyRate: 1 },
    test: async function () {
      const add = this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!;
      add.onFirstCall().rejects(Object.assign(new Error('Request failed with status code 400'), { response: { status: 400 } }));
      seedRound(this, counting({
        count: 3, step: 3, lastMoveAt: iso(-120),
        scores: { [bob(this).player.id]: { name: 'Bob', points: 6, moves: 3 } },
      }));
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(balance(this, bob(this))).to.equal(0);
      expect(broadcasts(this)).to.include('Points: Bob +6 (6 Dukes pending).');
      expect(Number(rows(this, 'minigames_owed')[0]!.value)).to.equal(6);
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(balance(this, bob(this))).to.equal(6);
      expect(Number(rows(this, 'minigames_owed')[0]!.value)).to.equal(0);
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(balance(this, bob(this))).to.equal(6);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a payout that may have gone through (timeout/5xx) is not retried, so it can never pay twice',
    userConfig: { games: ALL_PARTY_ON, pointsToCurrencyRate: 1 },
    test: async function () {
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.onFirstCall().rejects(new Error('timeout of 10000ms exceeded'));
      seedRound(this, counting({ count: 3, step: 3, lastMoveAt: iso(-120), scores: { [bob(this).player.id]: { name: 'Bob', points: 6, moves: 3 } } }));
      const r = await ok(this, this.runCronJob('closeLiveRound'));
      expect(rows(this, 'minigames_owed')).to.have.length(0);
      expect(JSON.stringify(r.logs)).to.include('CHECK BY HAND');
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(balance(this, bob(this))).to.equal(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a move whose save fails ends the round and pays the points earned so far',
    userConfig: { games: ALL_PARTY_ON },
    test: async function () {
      seedRound(this, counting({ count: 2, step: 2, lastPlayerId: bob(this).player.id, scores: { [bob(this).player.id]: { name: 'Bob', points: 4, moves: 2 } } }));
      this.client.stubs.variable.variableControllerUpdate!.onFirstCall().rejects(new Error('HTTP 503'));
      await ok(this, chat(this, ann(this), '3'));
      expect(round(this)).to.equal(null);
      expect(broadcasts(this)).to.include('COUNTING ended early because of a server error. Nobody loses points.');
      expect(stats(this, bob(this).player.id).totalPoints).to.equal(4);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a round stuck on a taken slot is ended by the cron after the grace time, paying once',
    userConfig: { games: ALL_PARTY_ON, pointsToCurrencyRate: 1 },
    test: async function () {
      seedRound(this, counting({ count: 2, step: 2, lastMoveAt: iso(-60 - 200), scores: { [bob(this).player.id]: { name: 'Bob', points: 4, moves: 2 } } }));
      this.variables.insert({ key: 'minigames_slot:r-counting:3', value: '1', expiresAt: iso(3600), gameServerId: this.gameServerId, moduleId: this.moduleId });
      await Promise.all([this.runCronJob('closeLiveRound'), this.runCronJob('closeLiveRound')]);
      expect(round(this)).to.equal(null);
      expect(balance(this, bob(this))).to.equal(4);
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(balance(this, bob(this))).to.equal(4);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a payout left behind by a crashed run is finished by the cron, players already paid are skipped',
    userConfig: { games: ALL_PARTY_ON, pointsToCurrencyRate: 1 },
    test: async function () {
      this.variables.insert({
        key: 'minigames_payout:r-x',
        value: JSON.stringify({ roundId: 'r-x', game: 'wordchain', createdAt: iso(-300), entries: [
          { playerId: ann(this).player.id, name: 'Ann', points: 10 },
          { playerId: bob(this).player.id, name: 'Bob', points: 7 },
        ] }),
        gameServerId: this.gameServerId, moduleId: this.moduleId,
      });
      // Ann was paid before the crash.
      this.variables.insert({ key: `minigames_paid:r-x:${ann(this).player.id}`, value: '1', expiresAt: iso(3600), gameServerId: this.gameServerId, moduleId: this.moduleId });
      await Promise.all([this.runCronJob('closeLiveRound'), this.runCronJob('closeLiveRound')]);
      expect(balance(this, ann(this))).to.equal(0);
      expect(balance(this, bob(this))).to.equal(7);
      expect(rows(this, 'minigames_payout:r-x')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'hot potato: the holder leaving hands the potato to another online player',
    userConfig: { games: ALL_PARTY_ON },
    random: [0],
    test: async function () {
      seedRound(this, potato(this, { holderId: bob(this).player.id, holderName: 'Bob', holderGameId: bob(this).pog.gameId }));
      actAs(this, bob(this));
      await ok(this, this.runHook('onPlayerDisconnect', { eventType: 'player-disconnected', eventData: {} }));
      const r = round(this);
      expect(r.holderId).to.not.equal(bob(this).player.id);
      expect(broadcasts(this)[0]).to.match(/^Bob left with the hot potato! It jumps to (Ann|Cid)\./);
      // Someone else leaving changes nothing.
      actAs(this, bob(this));
      await ok(this, this.runHook('onPlayerDisconnect', { eventType: 'player-disconnected', eventData: {} }));
      expect(round(this).step).to.equal(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'fire cron falls back to another game when hot potato cannot start',
    otherPlayers: [{ name: 'Bob', currency: 0, permissions: [] }],
    userConfig: { games: { trivia: false, scramble: false, reactionrace: false, mathrace: true, hotpotato: true } },
    random: [0.99],
    test: async function () {
      await ok(this, this.runCronJob('fireLiveRound'));
      expect(round(this).game).to.equal('mathrace');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a player whose payout fails is retried by the cron, the others are paid once',
    userConfig: { games: ALL_PARTY_ON, pointsToCurrencyRate: 1 },
    test: async function () {
      seedRound(this, counting({ count: 4, step: 4, lastMoveAt: iso(-120), scores: {
        [ann(this).player.id]: { name: 'Ann', points: 4, moves: 2 },
        [bob(this).player.id]: { name: 'Bob', points: 4, moves: 2 },
      } }));
      // Bob's player lookup fails once.
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerSearch!
        .withArgs({ filters: { gameServerId: [this.gameServerId], playerId: [bob(this).player.id] }, limit: 1 })
        .onFirstCall().rejects(new Error('HTTP 503'));
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(balance(this, ann(this))).to.equal(4);
      expect(balance(this, bob(this))).to.equal(0);
      expect(rows(this, 'minigames_payout:r-counting')).to.have.length(1);
      // The leftover payout is picked up once it is 2 minutes old.
      const p = rows(this, 'minigames_payout:r-counting')[0]!;
      p.value = JSON.stringify({ ...JSON.parse(p.value), createdAt: iso(-180) });
      await Promise.all([this.runCronJob('closeLiveRound'), this.runCronJob('closeLiveRound')]);
      expect(balance(this, ann(this))).to.equal(4);
      expect(balance(this, bob(this))).to.equal(4);
      expect(rows(this, 'minigames_payout:r-counting')).to.have.length(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a currency payout that may have failed is not shown as paid or pending',
    userConfig: { games: ALL_PARTY_ON, pointsToCurrencyRate: 1 },
    test: async function () {
      this.client.stubs.playerOnGameserver.playerOnGameServerControllerAddCurrency!.onFirstCall().rejects(new Error('timeout of 10000ms exceeded'));
      seedRound(this, counting({ count: 3, step: 3, lastMoveAt: iso(-120), scores: { [bob(this).player.id]: { name: 'Bob', points: 6, moves: 3 } } }));
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(broadcasts(this)).to.include('Points: Bob +6 (Dukes payout failed, tell an admin).');
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'hot potato: a holder leaving just before the boom gives the new holder the minimum fuse',
    userConfig: { games: ALL_PARTY_ON },
    random: [0],
    test: async function () {
      seedRound(this, potato(this, { holderId: bob(this).player.id, holderName: 'Bob', explodeAt: iso(3), hardEndAt: iso(3), fuseMinSec: 45 }));
      actAs(this, bob(this));
      await ok(this, this.runHook('onPlayerDisconnect', { eventType: 'player-disconnected', eventData: {} }));
      expect(round(this).explodeAt).to.equal(iso(45));
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'admin fire and cron fire at the same moment start only one round',
    userConfig: { games: { trivia: false, scramble: false, mathrace: false, reactionrace: false, counting: true } },
    test: async function () {
      const results = await Promise.all([
        cmd(this, ann(this), 'minigamesfirenow', { game: 'counting' }),
        this.runCronJob('fireLiveRound'),
      ]);
      void results;
      expect(rows(this, ROUND_KEY)).to.have.length(1);
      expect(broadcasts(this).filter((m) => m.startsWith('COUNTING!'))).to.have.length(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'ending a round whose payout row was already saved clears the round and pays nobody twice',
    userConfig: { games: ALL_PARTY_ON, pointsToCurrencyRate: 1 },
    test: async function () {
      seedRound(this, counting({ count: 2, step: 2, lastMoveAt: iso(-120), scores: { [bob(this).player.id]: { name: 'Bob', points: 4, moves: 2 } } }));
      this.variables.insert({
        key: 'minigames_payout:r-counting',
        value: JSON.stringify({ roundId: 'r-counting', game: 'counting', createdAt: iso(-10), entries: [{ playerId: bob(this).player.id, name: 'Bob', points: 4 }] }),
        gameServerId: this.gameServerId, moduleId: this.moduleId,
      });
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(round(this)).to.equal(null);
      expect(balance(this, bob(this))).to.equal(0); // not yet: the leftover is 10s old
      const p = rows(this, 'minigames_payout:r-counting')[0]!;
      p.value = JSON.stringify({ ...JSON.parse(p.value), createdAt: iso(-180) });
      await ok(this, this.runCronJob('closeLiveRound'));
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(balance(this, bob(this))).to.equal(4);
    },
  }),

  createModuleTest({
    ...BASE,
    name: '7D2D-safe: old commands and live rounds send no emoji and no line breaks',
    userConfig: { triviaQuestionSource: 'custom', games: { trivia: true, scramble: false, mathrace: false, reactionrace: false } },
    setup: function () {
      const add = (key: string, value: unknown) => this.variables.insert({ key, value: JSON.stringify(value), gameServerId: this.gameServerId, moduleId: this.moduleId });
      add('minigames_puzzle_today', { date: '2026-12-10', wordle: 'tiger', hangman: 'castle', hotcold: 500 });
      add(`minigames_session:${this.player.id}:wordle`, { guesses: ['tried', 'river'], solved: false, completedAt: null });
      add(`minigames_session:${this.player.id}:hotcold`, { guesses: [100, 700], solved: false });
      add(`minigames_stats:${this.player.id}`, { totalPoints: 50, gamesPlayed: 3, biggestScore: { points: 40, game: 'trivia', at: null }, perGame: { trivia: { points: 40, plays: 1, wins: 1 }, counting: { points: 10, plays: 1, wins: 5 } }, streaks: { wordle: { current: 1, best: 2 } } });
      add('minigames_content_wordle', { words: ['tiles', 'tiger', 'tried', 'river'] });
      add('minigames_content_wordlist', { words: ['tiles', 'tiger', 'tried', 'river'] });
      add('minigames_content_trivia', { questions: [{ question: 'Capital of\nFrance? \u{1F1EB}\u{1F1F7}', options: ['Paris', 'Rome', 'Oslo'], answerIndex: 0 }] });
      add('minigames_leaderboard_cache', { topPoints: [{ name: 'Ann', value: 50 }], topWordle: [], topHangman: [], topStreak: [], refreshedAt: 'now' });
    },
    test: async function () {
      await ok(this, cmd(this, ann(this), 'minigames'));
      await ok(this, cmd(this, ann(this), 'minigames', { game: 'wordle' }));
      await ok(this, cmd(this, ann(this), 'wordle'));
      await ok(this, cmd(this, ann(this), 'wordle', { guess: 'tiles' }));
      await ok(this, cmd(this, ann(this), 'hotcold'));
      await ok(this, cmd(this, ann(this), 'puzzle'));
      await ok(this, cmd(this, ann(this), 'minigamestats'));
      await ok(this, cmd(this, ann(this), 'minigamestop', { category: 'points' }));
      await ok(this, cmd(this, ann(this), 'minigamesreport'));
      await ok(this, cmd(this, ann(this), 'minigamesfirenow', { game: 'trivia' }));
      await ok(this, cmd(this, ann(this), 'minigamesskiproundnow'));
      const all = this.messages.map((m: any) => m.message);
      expect(all.length).to.be.greaterThan(20);
      for (const m of all) {
        expect(m, m).to.not.match(/\n/);
        expect(m, m).to.not.match(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2190}-\u{21FF}\u{2300}-\u{23FF}─-╿–—×÷]/u);
      }
      expect(all).to.include('2. r [I] v [E] [R]');
      expect(all).to.include('[T] [I] l [E] s (3/6 left)');
      expect(all).to.include('TRIVIA: Capital of France?');
      expect(all.filter((m: string) => m.startsWith('Options: '))).to.have.length(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'an expired step lock can be taken again, so a crashed move does not freeze the round',
    userConfig: { games: ALL_PARTY_ON },
    test: async function () {
      seedRound(this, counting());
      this.variables.insert({ key: 'minigames_slot:r-counting:1', value: '1', expiresAt: iso(-1), gameServerId: this.gameServerId, moduleId: this.moduleId });
      await ok(this, chat(this, ann(this), '1'));
      expect(round(this).count).to.equal(1);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'a round that already ended (row left behind) is only cleared: no second penalty, no second payout',
    userConfig: { games: ALL_PARTY_ON, pointsToCurrencyRate: 1 },
    test: async function () {
      seedStats(this, ann(this).player.id, 100);
      seedRound(this, potato(this, { explodeAt: iso(-1), hardEndAt: iso(-1), scores: { [bob(this).player.id]: { name: 'Bob', points: 5, moves: 1 } } }));
      this.variables.insert({ key: 'minigames_ended:r-hotpotato', value: '1', expiresAt: iso(3600), gameServerId: this.gameServerId, moduleId: this.moduleId });
      await ok(this, this.runCronJob('closeLiveRound'));
      expect(round(this)).to.equal(null);
      expect(broadcasts(this)).to.deep.equal([]);
      expect(stats(this, ann(this).player.id).totalPoints).to.equal(100);
      expect(balance(this, bob(this))).to.equal(0);
    },
  }),

  createModuleTest({
    ...BASE,
    name: 'trivia: emoji are stripped and emoji-only options are dropped',
    userConfig: { triviaQuestionSource: 'custom', games: { trivia: true, scramble: false, mathrace: false, reactionrace: false } },
    setup: function () {
      this.variables.insert({
        key: 'minigames_content_trivia',
        value: JSON.stringify({ questions: [{ question: 'Which planet has rings? ⭐', options: ['Saturn ⭐', '\u{1F34E}', 'Mars'], answerIndex: 0 }] }),
        gameServerId: this.gameServerId, moduleId: this.moduleId,
      });
    },
    test: async function () {
      await ok(this, cmd(this, ann(this), 'minigamesfirenow', { game: 'trivia' }));
      expect(broadcasts(this)[0]).to.equal('TRIVIA: Which planet has rings?');
      expect(broadcasts(this)[1]).to.match(/^Options: (Saturn, Mars|Mars, Saturn) - \/answer <choice> \(60s\)$/);
      expect(round(this).answer).to.equal('Saturn');
    },
  }),
];

describe('mini-games party modes', () => {
  for (const t of tests) t.run();
});
