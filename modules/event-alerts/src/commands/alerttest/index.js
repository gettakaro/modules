import { data, checkPermission, TakaroUserError } from '@takaro/helpers';
import { EVENT_NAMES, PERM_MANAGE, eventConfig, addLazyValues, deliver, getSetting, maskIp } from './ea-helpers.js';

const SAMPLE = {
  player: 'TestPlayer',
  killer: 'TestKiller',
  x: 100,
  y: 50,
  z: -200,
  reason: 'test reason',
  until: 'permanent',
  scope: 'this server',
  country: 'NL',
  city: 'Amsterdam',
  threshold: 3,
  minutes: 15,
};

const DISCORD_TEXT = {
  sent: 'sent',
  off: 'off for this event',
  'no-channel': 'skipped, no channel id set',
  'bad-channel': 'skipped, the channel id is not a number',
  failed: 'FAILED (is the Takaro bot in that channel?)',
  duplicate: 'skipped (duplicate)',
};

async function main() {
  const { gameServerId, pog, player, arguments: args, module: mod } = data;
  const userConfig = mod.userConfig;
  if (!checkPermission(pog, PERM_MANAGE)) {
    throw new TakaroUserError('You do not have permission to test event alerts.');
  }
  const prefix = await getSetting('commandPrefix', gameServerId, '/');
  const name = String(args.event || '').trim().toLowerCase();
  const key = EVENT_NAMES[name];
  if (!key) {
    await player.pm(`Usage: ${prefix}alerttest <event>. Events: ${Object.keys(EVENT_NAMES).join(', ')}`);
    return;
  }

  const cfg = eventConfig(userConfig, key);
  if (!cfg.toStaff && !cfg.toDiscord) {
    await player.pm(`${name}: staff and Discord are both off for this event, nothing to send.`);
    return;
  }
  const values = await addLazyValues(cfg.template, { ...SAMPLE, ip: maskIp('203.0.113.7', userConfig.showFullIp) }, gameServerId);
  const res = await deliver({
    gameServerId,
    moduleId: mod.moduleId,
    userConfig,
    cfg: { ...cfg, template: `[test] ${cfg.template}` },
    values,
  });
  await player.pm(
    `Test ${name} (alerts ${cfg.enabled ? 'on' : 'OFF'}): in-game to ${res.staff} staff, Discord ${DISCORD_TEXT[res.discord] || res.discord}`,
  );
}

await main();
