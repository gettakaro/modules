import { data, TakaroUserError, checkPermission } from '@takaro/helpers';
import {
  getSettingValue, passPotato,
} from './mini-games-helpers.js';

/** Everything typed after the command word (names can have spaces; text args only give the 1st word). */
function restOfLine(chatMessage, prefix, parsedArg) {
  const raw = String(chatMessage?.msg ?? '').trim();
  if (raw.startsWith(prefix)) {
    const afterPrefix = raw.slice(prefix.length).trim();
    const space = afterPrefix.search(/\s/);
    if (space > 0) return afterPrefix.slice(space).trim();
    return '';
  }
  return String(parsedArg ?? '').trim();
}

async function main() {
  const { pog, player, gameServerId, arguments: args, chatMessage, module: mod } = data;

  if (!checkPermission(pog, 'MINIGAMES_PLAY')) {
    throw new TakaroUserError('You do not have permission to use mini-games.');
  }

  const prefix = await getSettingValue(gameServerId, 'commandPrefix', '/');
  const parsed = args.player === '__status__' ? '' : args.player;
  const targetQuery = restOfLine(chatMessage, prefix, parsed);

  await passPotato({ gameServerId, moduleId: mod.moduleId, config: mod.userConfig, pog, player, targetQuery });
}

await main();
