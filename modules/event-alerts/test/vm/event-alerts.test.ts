import { expect } from '../../../../test/support/expect.ts';
import { describe } from 'node:test';
import { createModuleTest, single } from '@takaro/module-test';
import type { ModuleTest, PermissionFixture } from '@takaro/module-test';

const MODULE = new URL('../../', import.meta.url);
const CHANNEL = '123456789012345678';
const NONE: PermissionFixture = [];
const STAFF = { name: 'StaffSam', gameId: 'staff-1', online: true, permissions: [{ permission: 'EVENT_ALERTS_RECEIVE' }] };
const OFFLINE_STAFF = { name: 'AwayAmy', gameId: 'staff-2', online: false, permissions: [{ permission: 'EVENT_ALERTS_RECEIVE' }] };
const BOB = { name: 'Bob', gameId: 'bob-1', online: true, permissions: [] as PermissionFixture };
// Fixture POGs are created at 2024-01-01T00:00:00Z: two minutes later the player is brand new.
const FRESH_NOW = new Date('2024-01-01T00:02:00.000Z');
const LATER = new Date('2026-12-10T12:00:00.000Z');
const MIN = 60000;

const staffPms = (t: ModuleTest) => t.client.pmsTo(STAFF.gameId);
const discordCalls = (t: ModuleTest) => t.client.stubs.discord.discordControllerSendMessage!.getCalls().map((c) => c.args);
const discordTexts = (t: ModuleTest) => discordCalls(t).map((a: any) => a[1].message);

function okRun(result: { success: boolean; logs: unknown }) {
  expect(result.success, JSON.stringify(result.logs)).to.be.true;
}

function death(t: ModuleTest, ts: string, attacker?: { gameId: string; name: string }) {
  return t.runHook('on-death', {
    eventData: {
      player: { gameId: t.pog.gameId, name: t.player.name },
      ...(attacker ? { attacker } : {}),
      position: { x: 10.4, y: 20.6, z: -30.2 },
      timestamp: ts,
    },
  });
}

describe('event-alerts (module-VM)', () => {
  describe('join and first join', () => {
    createModuleTest({
      name: 'a brand-new player: first-join alert to online staff and Discord, not to offline staff',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Newbie' },
      otherPlayers: [STAFF, OFFLINE_STAFF, BOB],
      now: FRESH_NOW,
      userConfig: { discordChannelId: CHANNEL },
      test: async function () {
        okRun(await this.runHook('on-connect', { eventData: { timestamp: FRESH_NOW.toISOString() } }));
        expect(staffPms(this)).to.deep.equal(['[Alert] New player Newbie joined Test server for the first time']);
        expect(this.client.pmsTo(OFFLINE_STAFF.gameId)).to.deep.equal([]);
        expect(this.client.pmsTo(BOB.gameId)).to.deep.equal([]);
        expect(discordCalls(this)).to.deep.equal([[CHANNEL, { message: 'New player Newbie joined Test server for the first time' }]]);
      },
    }).run();

    createModuleTest({
      name: 'the same connect event twice (retry) alerts once; a later reconnect is a normal join, not a second first join',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Newbie' },
      otherPlayers: [STAFF],
      now: FRESH_NOW,
      userConfig: { join: { enabled: true, template: '{player} joined ({online} online)' } },
      test: async function () {
        const ev = { eventData: { timestamp: '2024-01-01T00:01:59.000Z' } };
        okRun(await this.runHook('on-connect', ev));
        okRun(await this.runHook('on-connect', ev));
        okRun(await this.runHook('on-connect', { eventData: { timestamp: '2024-01-01T00:02:00.000Z' } }));
        expect(staffPms(this)).to.deep.equal([
          '[Alert] New player Newbie joined Test server for the first time',
          '[Alert] Newbie joined (2 online)',
        ]);
      },
    }).run();

    createModuleTest({
      name: 'first join with no target falls back to the normal join alert',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Newbie' },
      otherPlayers: [STAFF],
      now: FRESH_NOW,
      userConfig: { firstJoin: { toStaff: false, toDiscord: false }, join: { enabled: true, template: '{player} joined' } },
      test: async function () {
        okRun(await this.runHook('on-connect', { eventData: { timestamp: FRESH_NOW.toISOString() } }));
        expect(staffPms(this)).to.deep.equal(['[Alert] Newbie joined']);
      },
    }).run();

    createModuleTest({
      name: 'a muted first-join alert stays muted (no fallback to a normal join alert)',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Newbie' },
      otherPlayers: [STAFF],
      now: FRESH_NOW,
      userConfig: { firstJoin: { maxPerMinute: 1 }, join: { enabled: true, template: '{player} joined' } },
      setup: function () {
        const bucket = Math.floor(FRESH_NOW.getTime() / MIN);
        this.variables.insert({
          key: `ea_rate:firstJoin:${bucket}`,
          value: '5',
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
          expiresAt: new Date(FRESH_NOW.getTime() + MIN).toISOString(),
        });
      },
      test: async function () {
        okRun(await this.runHook('on-connect', { eventData: { timestamp: FRESH_NOW.toISOString() } }));
        expect(staffPms(this)).to.deep.equal([]);
      },
    }).run();

    createModuleTest({
      name: 'an old player gets no first-join alert; join is off by default',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [STAFF],
      now: LATER,
      test: async function () {
        okRun(await this.runHook('on-connect', { eventData: { timestamp: LATER.toISOString() } }));
        expect(staffPms(this)).to.deep.equal([]);
        expect(discordCalls(this)).to.deep.equal([]);
      },
    }).run();

    createModuleTest({
      name: 'join cooldown: the same player reconnecting within the cooldown is not announced again',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Regular' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { join: { enabled: true, template: '{player} joined', cooldownSeconds: 300 } },
      test: async function () {
        okRun(await this.runHook('on-connect', { eventData: { timestamp: '2026-12-10T11:59:00.000Z' } }));
        okRun(await this.runHook('on-connect', { eventData: { timestamp: '2026-12-10T11:59:30.000Z' } }));
        expect(staffPms(this)).to.deep.equal(['[Alert] Regular joined']);
      },
    }).run();

    createModuleTest({
      name: 'a player with EVENT_ALERTS_HIDDEN is never announced',
      module: MODULE,
      permissions: [{ permission: 'EVENT_ALERTS_HIDDEN' }],
      otherPlayers: [STAFF],
      now: FRESH_NOW,
      userConfig: { join: { enabled: true }, discordChannelId: CHANNEL },
      test: async function () {
        okRun(await this.runHook('on-connect', { eventData: { timestamp: FRESH_NOW.toISOString() } }));
        expect(staffPms(this)).to.deep.equal([]);
        expect(discordCalls(this)).to.deep.equal([]);
      },
    }).run();
  });

  describe('Discord delivery', () => {
    createModuleTest({
      name: 'no channel id set: no Discord call at all, in-game alert still sent',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Newbie' },
      otherPlayers: [STAFF],
      now: FRESH_NOW,
      test: async function () {
        okRun(await this.runHook('on-connect', { eventData: { timestamp: FRESH_NOW.toISOString() } }));
        expect(staffPms(this)).to.have.length(1);
        expect(this.client.stubs.discord.discordControllerSendMessage).to.not.have.been.called;
      },
    }).run();

    createModuleTest({
      name: 'a channel id that is not a number (or only spaces) is skipped, no Discord call',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Newbie' },
      otherPlayers: [STAFF],
      now: FRESH_NOW,
      userConfig: { discordChannelId: '#staff-alerts', firstJoin: { discordChannelId: '   ' } },
      test: async function () {
        const result = await this.runHook('on-connect', { eventData: { timestamp: FRESH_NOW.toISOString() } });
        okRun(result);
        expect(staffPms(this)).to.have.length(1);
        expect(this.client.stubs.discord.discordControllerSendMessage).to.not.have.been.called;
        expect(JSON.stringify(result.logs)).to.include('is not a Discord channel id');
      },
    }).run();

    createModuleTest({
      name: 'Discord failing does not stop the in-game alert or fail the hook',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Newbie' },
      otherPlayers: [STAFF],
      now: FRESH_NOW,
      userConfig: { discordChannelId: CHANNEL },
      setup: function () {
        this.client.stubs.discord.discordControllerSendMessage!.rejects(new Error('Missing Access'));
      },
      test: async function () {
        const result = await this.runHook('on-connect', { eventData: { timestamp: FRESH_NOW.toISOString() } });
        okRun(result);
        expect(staffPms(this)).to.have.length(1);
        expect(JSON.stringify(result.logs)).to.include('Discord post failed');
      },
    }).run();

    createModuleTest({
      name: 'per-event channel overrides the main one; staff can be turned off per event',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Newbie' },
      otherPlayers: [STAFF],
      now: FRESH_NOW,
      userConfig: { discordChannelId: CHANNEL, firstJoin: { discordChannelId: '999999999999999999', toStaff: false } },
      test: async function () {
        okRun(await this.runHook('on-connect', { eventData: { timestamp: FRESH_NOW.toISOString() } }));
        expect(staffPms(this)).to.deep.equal([]);
        expect(discordCalls(this).map((a: any) => a[0])).to.deep.equal(['999999999999999999']);
      },
    }).run();

    createModuleTest({
      name: 'player names and reasons cannot ping @everyone or users in Discord; the admin template can',
      module: MODULE,
      permissions: NONE,
      player: { name: '@everyone <@123>' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { discordChannelId: CHANNEL, kick: { enabled: true, template: '<@&42> {player} kicked: {reason}' } },
      test: async function () {
        okRun(
          await this.runHook('on-kick', { eventData: { reason: 'spam\n@here', timestamp: LATER.toISOString() } }),
        );
        const [text] = discordTexts(this);
        expect(text.startsWith('<@&42> ')).to.be.true;
        expect(text).to.not.match(/@everyone|@here|<@123>/);
        expect(text).to.not.include('\n');
        expect(staffPms(this)).to.deep.equal(['[Alert] <@&42> @everyone <@123> kicked: spam @here']);
      },
    }).run();
  });

  describe('death and PvP kill', () => {
    createModuleTest({
      name: 'a PvP death sends the kill alert only (not also a death alert)',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Victim' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { death: { enabled: true } },
      test: async function () {
        okRun(await death(this, LATER.toISOString(), { gameId: 'killer-1', name: 'Killer' }));
        expect(staffPms(this)).to.deep.equal(['[Alert] Killer killed Victim']);
      },
    }).run();

    createModuleTest({
      name: 'a non-PvP death uses the death alert with rounded position; suicide is not PvP',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Victim' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { death: { enabled: true, cooldownSeconds: 0 } },
      test: async function () {
        okRun(await death(this, '2026-12-10T11:00:00.000Z'));
        okRun(await death(this, '2026-12-10T11:01:00.000Z', { gameId: this.pog.gameId, name: 'Victim' }));
        expect(staffPms(this)).to.deep.equal(['[Alert] Victim died at 10 21 -30', '[Alert] Victim died at 10 21 -30']);
      },
    }).run();

    createModuleTest({
      name: 'kill streak: max per minute caps it, one muted line, then quiet',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Victim' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { pvpKill: { maxPerMinute: 2 }, discordChannelId: CHANNEL },
      test: async function () {
        for (let i = 0; i < 6; i++) {
          okRun(await death(this, `2026-12-10T11:59:0${i}.000Z`, { gameId: 'killer-1', name: 'Killer' }));
        }
        expect(staffPms(this)).to.deep.equal([
          '[Alert] Killer killed Victim',
          '[Alert] Killer killed Victim',
          '[Alert] More pvpKill alerts this minute are muted (limit 2 per minute)',
        ]);
        expect(discordTexts(this)).to.have.length(3);
      },
    }).run();

    createModuleTest({
      name: 'self-kill without eventData.player is a death, not a PvP kill',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Victim', gameId: 'victim-1' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { death: { enabled: true, template: '{player} died' } },
      test: async function () {
        okRun(await this.runHook('on-death', { eventData: { attacker: { gameId: 'victim-1', name: 'Victim' }, timestamp: LATER.toISOString() } }));
        expect(staffPms(this)).to.deep.equal(['[Alert] Victim died']);
      },
    }).run();

    createModuleTest({
      name: 'maxPerMinute 0 means no limit',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Victim' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { pvpKill: { maxPerMinute: 0 } },
      test: async function () {
        for (let i = 0; i < 5; i++) {
          okRun(await death(this, `2026-12-10T11:59:0${i}.000Z`, { gameId: 'killer-1', name: 'Killer' }));
        }
        expect(staffPms(this)).to.have.length(5);
      },
    }).run();

    createModuleTest({
      name: 'kill alert off: a PvP death falls back to the death alert when that is on',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Victim' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { pvpKill: { enabled: false }, death: { enabled: true, template: '{player} died ({killer})' } },
      test: async function () {
        okRun(await death(this, LATER.toISOString(), { gameId: 'killer-1', name: 'Killer' }));
        expect(staffPms(this)).to.deep.equal(['[Alert] Victim died (Killer)']);
      },
    }).run();

    createModuleTest({
      name: 'the same death event delivered twice alerts once',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Victim' },
      otherPlayers: [STAFF],
      now: LATER,
      test: async function () {
        const results = await Promise.all([
          death(this, LATER.toISOString(), { gameId: 'killer-1', name: 'Killer' }),
          death(this, LATER.toISOString(), { gameId: 'killer-1', name: 'Killer' }),
        ]);
        results.forEach(okRun);
        expect(staffPms(this)).to.deep.equal(['[Alert] Killer killed Victim']);
      },
    }).run();
  });

  describe('ban, kick, new IP', () => {
    createModuleTest({
      name: 'ban alert with reason, scope and end time',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Griefer' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { discordChannelId: CHANNEL },
      test: async function () {
        okRun(
          await this.runHook('on-ban', {
            eventData: { reason: 'griefing', until: '2026-12-17T12:00:00.000Z', isGlobal: false, takaroManaged: true, timestamp: LATER.toISOString() },
          }),
        );
        expect(staffPms(this)).to.deep.equal(['[Alert] Griefer was banned (this server, until 2026-12-17 12:00 UTC): griefing']);
        expect(discordTexts(this)).to.deep.equal(['Griefer was banned (this server, until 2026\\-12\\-17 12:00 UTC): griefing']);
      },
    }).run();

    createModuleTest({
      name: 'global ban already posted to this Discord channel by another server: staff PM yes, Discord no',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Griefer' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { discordChannelId: CHANNEL },
      setup: function () {
        this.variables.insert({
          key: `ea_dc:ban:${this.player.id}:${LATER.toISOString()}:${CHANNEL}`,
          value: '1',
          moduleId: this.moduleId,
          expiresAt: new Date(LATER.getTime() + 5 * MIN).toISOString(),
        });
      },
      test: async function () {
        okRun(
          await this.runHook('on-ban', {
            eventData: { reason: 'cheating', isGlobal: true, takaroManaged: true, timestamp: LATER.toISOString() },
          }),
        );
        expect(staffPms(this)).to.deep.equal(['[Alert] Griefer was banned (all servers, until permanent): cheating']);
        expect(this.client.stubs.discord.discordControllerSendMessage).to.not.have.been.called;
      },
    }).run();

    createModuleTest({
      name: 'global ban: the first server posts it to Discord',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Griefer' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { discordChannelId: CHANNEL },
      test: async function () {
        okRun(await this.runHook('on-ban', { eventData: { isGlobal: true, takaroManaged: true, timestamp: LATER.toISOString() } }));
        expect(discordTexts(this)).to.deep.equal(['Griefer was banned (all servers, until permanent): no reason given']);
      },
    }).run();

    createModuleTest({
      name: 'a ROOT admin is not hidden: a new IP on an admin account still alerts',
      module: MODULE,
      permissions: 'ROOT',
      player: { name: 'Owner' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { newIp: { enabled: true } },
      test: async function () {
        okRun(await this.runHook('on-new-ip', { eventData: { ip: '::ffff:203.0.113.7', country: 'US', timestamp: LATER.toISOString() } }));
        expect(staffPms(this)).to.deep.equal(['[Alert] Owner connected from a new IP 203.0.x.x (US)']);
      },
    }).run();

    createModuleTest({
      name: 'IP masking never leaks a full IPv4 (ip:port, ::ffff:, [v6]:port)',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Traveler' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { newIp: { enabled: true, template: '{ip}' }, staffPrefix: '' },
      test: async function () {
        const ips = ['203.0.113.7:25565', '::FFFF:198.51.100.9', '[2001:db8::1]:27015', 'garbage', '::ffff:cb00:7107', '::abcd:1234'];
        for (const [i, ip] of ips.entries()) {
          okRun(await this.runHook('on-new-ip', { eventData: { ip, timestamp: `2026-12-10T11:5${i}:00.000Z` } }));
        }
        expect(staffPms(this)).to.deep.equal(['203.0.x.x', '198.51.x.x', '2001:db8:x:x', 'masked', '0:0:x:x', '0:0:x:x']);
        expect(JSON.stringify(this.variables.all)).to.not.include('203.0.113.7');
      },
    }).run();

    createModuleTest({
      name: 'an emptied message box falls back to the default text',
      module: MODULE,
      permissions: NONE,
      player: { name: 'A' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { kick: { enabled: true, template: '  ' } },
      test: async function () {
        okRun(await this.runHook('on-kick', { eventData: { reason: 'AFK', timestamp: LATER.toISOString() } }));
        expect(staffPms(this)).to.deep.equal(['[Alert] A was kicked: AFK']);
      },
    }).run();

    createModuleTest({
      name: 'global ban: a failed Discord post gives the claim back so another server can post it',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Griefer' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { discordChannelId: CHANNEL },
      setup: function () {
        this.client.stubs.discord.discordControllerSendMessage!.onFirstCall().rejects(new Error('503'));
      },
      test: async function () {
        okRun(await this.runHook('on-ban', { eventData: { isGlobal: true, takaroManaged: true, timestamp: LATER.toISOString() } }));
        expect(this.variables.all.filter((r) => r.key.startsWith('ea_dc:'))).to.deep.equal([]);
        expect(staffPms(this)).to.have.length(1);
      },
    }).run();

    createModuleTest({
      name: 'Discord markdown in player text is escaped (no masked phishing links)',
      module: MODULE,
      permissions: NONE,
      player: { name: '[Staff login](https://evil.example)' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { discordChannelId: CHANNEL, kick: { enabled: true, template: '**{player}** kicked: {reason}' } },
      test: async function () {
        okRun(await this.runHook('on-kick', { eventData: { reason: '# big `code`', timestamp: LATER.toISOString() } }));
        expect(discordTexts(this)).to.deep.equal([
          '**\\[Staff login\\]\\(https://evil.example\\)** kicked: \\# big \\`code\\`',
        ]);
        expect(staffPms(this)).to.deep.equal(['[Alert] **[Staff login](https://evil.example)** kicked: # big `code`']);
      },
    }).run();

    createModuleTest({
      name: 'global ban wave: the muted note goes to a Discord channel once, not once per server',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Griefer' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { discordChannelId: CHANNEL, ban: { maxPerMinute: 1 } },
      setup: function () {
        const bucket = Math.floor(LATER.getTime() / MIN);
        const exp = new Date(LATER.getTime() + MIN).toISOString();
        this.variables.insert({ key: `ea_rate:ban:${bucket}`, value: '1', gameServerId: this.gameServerId, moduleId: this.moduleId, expiresAt: exp });
        this.variables.insert({ key: `ea_dc:muted:ban:${bucket}:${CHANNEL}`, value: '1', moduleId: this.moduleId, expiresAt: exp });
      },
      test: async function () {
        okRun(await this.runHook('on-ban', { eventData: { isGlobal: true, takaroManaged: true, timestamp: LATER.toISOString() } }));
        expect(staffPms(this)).to.deep.equal(['[Alert] More ban alerts this minute are muted (limit 1 per minute)']);
        expect(this.client.stubs.discord.discordControllerSendMessage).to.not.have.been.called;
      },
    }).run();

    createModuleTest({
      name: 'kick is off by default',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [STAFF],
      now: LATER,
      test: async function () {
        okRun(await this.runHook('on-kick', { eventData: { reason: 'AFK', timestamp: LATER.toISOString() } }));
        expect(staffPms(this)).to.deep.equal([]);
      },
    }).run();

    createModuleTest({
      name: 'new IP: masked by default, repeated events for the same IP alert once',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Traveler' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { newIp: { enabled: true } },
      test: async function () {
        const ev = (ts: string) => ({ eventData: { ip: '203.0.113.7', country: 'DE', city: null, timestamp: ts } });
        okRun(await this.runHook('on-new-ip', ev('2026-12-10T11:59:00.000Z')));
        okRun(await this.runHook('on-new-ip', ev('2026-12-10T11:59:02.000Z')));
        expect(staffPms(this)).to.deep.equal(['[Alert] Traveler connected from a new IP 203.0.x.x (DE)']);
      },
    }).run();

    createModuleTest({
      name: 'new IP: full IP and city when the admin wants it, custom prefix',
      module: MODULE,
      permissions: NONE,
      player: { name: 'Traveler' },
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: { showFullIp: true, staffPrefix: '', newIp: { enabled: true, template: '{player} {ip} {city} {nope}' } },
      test: async function () {
        okRun(await this.runHook('on-new-ip', { eventData: { ip: '203.0.113.7', city: 'Berlin', timestamp: LATER.toISOString() } }));
        expect(staffPms(this)).to.deep.equal(['Traveler 203.0.113.7 Berlin {nope}']);
      },
    }).run();
  });

  describe('low population cron', () => {
    const LOWPOP = { lowPopulation: { enabled: true, threshold: 3, minutes: 15, cooldownMinutes: 60 }, discordChannelId: CHANNEL };

    createModuleTest({
      name: 'first low reading only starts the clock; no alert yet',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: LOWPOP,
      test: async function () {
        okRun(await this.runCronJob('low-population'));
        expect(staffPms(this)).to.deep.equal([]);
        const since = this.variables.all.find((r) => r.key === 'ea_lowpop_since')!;
        expect(JSON.parse(since.value)).to.deep.equal({ since: LATER.getTime(), seen: LATER.getTime() });
      },
    }).run();

    createModuleTest({
      name: 'low for long enough: one alert, overlapping/next runs stay quiet during the cooldown',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: LOWPOP,
      setup: function () {
        this.variables.insert({
          key: 'ea_lowpop_since',
          value: JSON.stringify({ since: LATER.getTime() - 20 * MIN, seen: LATER.getTime() - MIN }),
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
        });
      },
      test: async function () {
        const results = await Promise.all([this.runCronJob('low-population'), this.runCronJob('low-population')]);
        results.forEach(okRun);
        okRun(await this.runCronJob('low-population'));
        expect(staffPms(this)).to.deep.equal(['[Alert] Low population on Test server: 2 online, below 3 for 20 minutes']);
        expect(discordTexts(this)).to.deep.equal(['Low population on Test server: 2 online, below 3 for 20 minutes']);
      },
    }).run();

    createModuleTest({
      name: 'enough players: the low stretch resets',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [STAFF, BOB],
      now: LATER,
      userConfig: LOWPOP,
      setup: function () {
        this.variables.insert({
          key: 'ea_lowpop_since',
          value: JSON.stringify({ since: LATER.getTime() - 20 * MIN, seen: LATER.getTime() - MIN }),
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
        });
      },
      test: async function () {
        okRun(await this.runCronJob('low-population'));
        expect(staffPms(this)).to.deep.equal([]);
        expect(this.variables.all.filter((r) => r.key === 'ea_lowpop_since')).to.deep.equal([]);
      },
    }).run();

    createModuleTest({
      name: 'server offline: no alert',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: LOWPOP,
      setup: function () {
        this.variables.insert({
          key: 'ea_lowpop_since',
          value: JSON.stringify({ since: LATER.getTime() - 20 * MIN, seen: LATER.getTime() - MIN }),
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
        });
        this.client.stubs.gameserver.gameServerControllerGetOne!.callsFake(async (id: string) =>
          single({ id, name: 'Test server', reachable: false }),
        );
      },
      test: async function () {
        okRun(await this.runCronJob('low-population'));
        expect(staffPms(this)).to.deep.equal([]);
        expect(discordCalls(this)).to.deep.equal([]);
      },
    }).run();

    createModuleTest({
      name: 'an old stretch (not seen for 5+ minutes, e.g. alert was off) starts over: no alert with stale minutes',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: LOWPOP,
      setup: function () {
        this.variables.insert({
          key: 'ea_lowpop_since',
          value: JSON.stringify({ since: LATER.getTime() - 3 * 24 * 60 * MIN, seen: LATER.getTime() - 3 * 24 * 60 * MIN }),
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
        });
      },
      test: async function () {
        okRun(await this.runCronJob('low-population'));
        expect(staffPms(this)).to.deep.equal([]);
        const since = this.variables.all.find((r) => r.key === 'ea_lowpop_since')!;
        expect(JSON.parse(since.value).since).to.equal(LATER.getTime());
      },
    }).run();

    createModuleTest({
      name: 'empty server with includeEmpty off: no alert, and the stretch is marked as filling up from empty',
      module: MODULE,
      permissions: NONE,
      player: { online: false },
      now: LATER,
      userConfig: LOWPOP,
      setup: function () {
        this.variables.insert({
          key: 'ea_lowpop_since',
          value: JSON.stringify({ since: LATER.getTime() - 20 * MIN, seen: LATER.getTime() - MIN }),
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
        });
      },
      test: async function () {
        okRun(await this.runCronJob('low-population'));
        expect(this.messages).to.deep.equal([]);
        const rows = this.variables.all.filter((r) => r.key === 'ea_lowpop_since');
        expect(rows.map((r) => JSON.parse(r.value))).to.deep.equal([{ fromEmpty: true, seen: LATER.getTime() }]);
      },
    }).run();

    createModuleTest({
      name: 'morning after an empty night (includeEmpty off): a few players for hours never alert',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: LOWPOP,
      setup: function () {
        this.variables.insert({
          key: 'ea_lowpop_since',
          value: JSON.stringify({ fromEmpty: true, seen: LATER.getTime() - 3 * 60 * MIN }),
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
        });
      },
      test: async function () {
        okRun(await this.runCronJob('low-population'));
        okRun(await this.runCronJob('low-population'));
        expect(staffPms(this)).to.deep.equal([]);
        expect(discordCalls(this)).to.deep.equal([]);
        expect(this.variables.all.filter((r) => r.key === 'ea_lowpop_sent')).to.deep.equal([]);
        const rows = this.variables.all.filter((r) => r.key === 'ea_lowpop_since');
        expect(rows.map((r) => JSON.parse(r.value))).to.deep.equal([{ fromEmpty: true, seen: LATER.getTime() }]);
      },
    }).run();

    createModuleTest({
      name: 'morning ramp-up: once the count reached the threshold, a later drop alerts as normal',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [STAFF, BOB],
      now: LATER,
      userConfig: LOWPOP,
      setup: function () {
        this.variables.insert({
          key: 'ea_lowpop_since',
          value: JSON.stringify({ fromEmpty: true, seen: LATER.getTime() - MIN }),
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
        });
      },
      test: async function () {
        okRun(await this.runCronJob('low-population'));
        expect(this.variables.all.filter((r) => r.key === 'ea_lowpop_since')).to.deep.equal([]);
      },
    }).run();

    createModuleTest({
      name: 'server offline with includeEmpty off: the next low count is a ramp-up, no alert',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [STAFF],
      now: LATER,
      userConfig: LOWPOP,
      setup: function () {
        this.variables.insert({
          key: 'ea_lowpop_since',
          value: JSON.stringify({ since: LATER.getTime() - 20 * MIN, seen: LATER.getTime() - MIN }),
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
        });
        this.client.stubs.gameserver.gameServerControllerGetOne!.callsFake(async (id: string) =>
          single({ id, name: 'Test server', reachable: false }),
        );
      },
      test: async function () {
        okRun(await this.runCronJob('low-population'));
        const rows = this.variables.all.filter((r) => r.key === 'ea_lowpop_since');
        expect(rows.map((r) => JSON.parse(r.value))).to.deep.equal([{ fromEmpty: true, seen: LATER.getTime() }]);
      },
    }).run();

    createModuleTest({
      name: 'includeEmpty on: an empty server is low too and alerts after the minutes',
      module: MODULE,
      permissions: NONE,
      player: { online: false },
      otherPlayers: [OFFLINE_STAFF],
      now: LATER,
      userConfig: { ...LOWPOP, lowPopulation: { ...LOWPOP.lowPopulation, includeEmpty: true } },
      setup: function () {
        this.variables.insert({
          key: 'ea_lowpop_since',
          value: JSON.stringify({ since: LATER.getTime() - 20 * MIN, seen: LATER.getTime() - MIN }),
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
        });
      },
      test: async function () {
        okRun(await this.runCronJob('low-population'));
        expect(discordTexts(this)).to.deep.equal(['Low population on Test server: 0 online, below 3 for 20 minutes']);
      },
    }).run();

    createModuleTest({
      name: 'alert reached nobody (no staff online, no channel): no cooldown, tries again next run',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [OFFLINE_STAFF],
      now: LATER,
      userConfig: { lowPopulation: { enabled: true, threshold: 3, minutes: 15 } },
      setup: function () {
        this.variables.insert({
          key: 'ea_lowpop_since',
          value: JSON.stringify({ since: LATER.getTime() - 20 * MIN, seen: LATER.getTime() - MIN }),
          gameServerId: this.gameServerId,
          moduleId: this.moduleId,
        });
      },
      test: async function () {
        okRun(await this.runCronJob('low-population'));
        expect(this.variables.all.filter((r) => r.key === 'ea_lowpop_sent')).to.deep.equal([]);
      },
    }).run();

    createModuleTest({
      name: 'off by default: does nothing',
      module: MODULE,
      permissions: NONE,
      otherPlayers: [STAFF],
      now: LATER,
      test: async function () {
        okRun(await this.runCronJob('low-population'));
        expect(staffPms(this)).to.deep.equal([]);
        expect(this.variables.all).to.deep.equal([]);
      },
    }).run();
  });

  describe('alerttest command', () => {
    createModuleTest({
      name: 'without EVENT_ALERTS_MANAGE: refused',
      module: MODULE,
      permissions: NONE,
      test: async function () {
        const result = await this.runCommand('alerttest', { event: 'ban' });
        expect(this.userError(result)).to.equal('You do not have permission to test event alerts.');
      },
    }).run();

    createModuleTest({
      name: 'no or unknown event: shows the list with the server prefix',
      module: MODULE,
      permissions: [{ permission: 'EVENT_ALERTS_MANAGE' }],
      settings: { commandPrefix: '!' },
      test: async function () {
        okRun(await this.runCommand('alerttest'));
        expect(this.pms()).to.deep.equal([
          'Usage: !alerttest <event>. Events: join, firstjoin, death, kill, ban, kick, newip, lowpop',
        ]);
      },
    }).run();

    createModuleTest({
      name: 'sends a [test] alert to staff and Discord, and reports where it went (even when the event is off)',
      module: MODULE,
      permissions: [{ permission: 'EVENT_ALERTS_MANAGE' }],
      otherPlayers: [STAFF],
      userConfig: { discordChannelId: CHANNEL },
      test: async function () {
        okRun(await this.runCommand('alerttest', { event: 'Kick' }));
        expect(staffPms(this)).to.deep.equal(['[Alert] [test] TestPlayer was kicked: test reason']);
        expect(discordTexts(this)).to.deep.equal(['[test] TestPlayer was kicked: test reason']);
        expect(this.pms().at(-1)).to.equal('Test kick (alerts OFF): in-game to 1 staff, Discord sent');
      },
    }).run();

    createModuleTest({
      name: 'no channel: says Discord was skipped',
      module: MODULE,
      permissions: [{ permission: 'EVENT_ALERTS_MANAGE' }],
      test: async function () {
        okRun(await this.runCommand('alerttest', { event: 'lowpop' }));
        expect(this.client.stubs.discord.discordControllerSendMessage).to.not.have.been.called;
        expect(this.pms().at(-1)).to.equal('Test lowpop (alerts OFF): in-game to 0 staff, Discord skipped, no channel id set');
      },
    }).run();
  });
});
