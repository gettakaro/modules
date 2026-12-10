import { data, TakaroUserError, checkPermission } from '@takaro/helpers';
import { countingRecord, isLiveGameEnabled } from './mini-games-helpers.js';

async function main() {
  const { pog, gameServerId, arguments: args, module: mod } = data;

  if (!checkPermission(pog, 'MINIGAMES_PLAY')) {
    throw new TakaroUserError('You do not have permission to use mini-games.');
  }

  // 'all' is the defaultValue used when no game arg is provided
  const rawGame = args.game ? args.game.toLowerCase().trim() : null;
  const game = (rawGame && rawGame !== 'all') ? rawGame : null;

  const gameHelp = {
    wordle: 'Wordle: Guess the daily 5-letter word in 6 tries. /wordle <guess> or /wordle to check status. [A] = right spot, (A) = wrong spot, a = not in the word.',
    hangman: 'Hangman: Guess the daily word letter by letter (6 wrong max). /hangman <letter|word> or /hangman for status.',
    hotcold: 'Hot/Cold: Guess the secret number 1-1000 in 8 tries. /hotcold <number> or /hotcold for status.',
    trivia: 'Trivia: Live rounds - first to /answer <answer> wins!',
    scramble: 'Scramble: Live rounds - unscramble the word. /answer <word>',
    mathrace: 'Math race: Live rounds - solve the equation. /answer <number>',
    reactionrace: 'Reaction race: Live rounds - type the token in chat to win!',
    wordchain: 'Word chain (party round): type a word in chat that starts with the last letter of the previous word. No repeats, not twice in a row. Points per word, bonus for the last word.',
    counting: 'Counting (party round): count up together in chat, one number per message, not twice in a row. A wrong number breaks the chain. Points per number.',
    hotpotato: 'Hot potato (party round): the holder passes it with /potato <player> before it blows. Passing scores points, the holder at the boom loses points. /potato alone shows who has it.',
    answer: '/answer <response> - Answer the currently active live round.',
    stats: '/minigamestats [player] - View stats. /minigamestop <points|wordle|hangman|streak|wordchain|counting|hotpotato> - Leaderboards.',
    puzzle: '/puzzle - Today\'s puzzle status and time until midnight rollover.',
  };

  if (game) {
    const help = gameHelp[game];
    if (!help) {
      throw new TakaroUserError(`Unknown game: "${args.game}". Valid games: wordle, hangman, hotcold, trivia, scramble, mathrace, reactionrace, wordchain, counting, hotpotato`);
    }
    let note = '';
    if (['wordchain', 'counting', 'hotpotato'].includes(game) && !isLiveGameEnabled(mod.userConfig, game)) {
      note = ' (Not switched on on this server.)';
    }
    if (game === 'counting') {
      const record = await countingRecord(gameServerId, mod.moduleId);
      if (record?.count) note += ` Server record: ${record.count}.`;
    }
    await pog.pm(help + note);
    return;
  }

  const lines = [
    'miniGames - Unified mini-game module',
    'Daily puzzles: /wordle  /hangman  /hotcold',
    'Live rounds: /answer <response>',
    'Party rounds (if on): wordchain, counting, hotpotato',
    'Stats: /minigamestats  /minigamestop <points|wordle|hangman|streak|wordchain|counting|hotpotato>',
    'Status: /puzzle',
    'Type /minigames <game> for per-game rules (e.g. /minigames wordle)',
  ];
  for (const line of lines.filter((l) => l.trim())) await pog.pm(line.trim());
}

await main();
