import { takaro, TakaroUserError, checkPermission } from '@takaro/helpers';

// ─── OpenTDB category map (lifted from 7dtd_triviaTime) ───────────────────────
export const OPENTDB_CATEGORIES = {
  general_knowledge: 9, books: 10, film: 11, music: 12, musicals_theatres: 13,
  television: 14, video_games: 15, board_games: 16, science_nature: 17,
  computers: 18, mathematics: 19, mythology: 20, sports: 21, geography: 22,
  history: 23, politics: 24, art: 25, celebrities: 26, animals: 27,
  vehicles: 28, comics: 29, gadgets: 30, anime_manga: 31, cartoon_animations: 32
};

// ─── HTML entity decoder ──────────────────────────────────────────────────────
export function decodeHtmlEntities(s) {
  if (!s) return s;
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&eacute;/g, 'é')
    .replace(/&egrave;/g, 'è')
    .replace(/&ecirc;/g, 'ê')
    .replace(/&agrave;/g, 'à')
    .replace(/&ugrave;/g, 'ù')
    .replace(/&uuml;/g, 'ü')
    .replace(/&ouml;/g, 'ö')
    .replace(/&auml;/g, 'ä')
    .replace(/&ntilde;/g, 'ñ')
    .replace(/&hellip;/g, '...')
    .replace(/&mdash;/g, '-')
    .replace(/&ndash;/g, '-')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)));
}

// ─── Variable helpers ─────────────────────────────────────────────────────────

export async function getVariable(gameServerId, moduleId, key) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: [key], gameServerId: [gameServerId], moduleId: [moduleId] },
  });
  if (res.data.data.length === 0) return null;
  try {
    return JSON.parse(res.data.data[0].value);
  } catch {
    return res.data.data[0].value;
  }
}

export async function setVariable(gameServerId, moduleId, key, value) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  const existing = await takaro.variable.variableControllerSearch({
    filters: { key: [key], gameServerId: [gameServerId], moduleId: [moduleId] },
  });
  if (existing.data.data.length > 0) {
    await takaro.variable.variableControllerUpdate(existing.data.data[0].id, { value: serialized });
  } else {
    await takaro.variable.variableControllerCreate({ key, value: serialized, gameServerId, moduleId });
  }
}

export async function deleteVariable(gameServerId, moduleId, key) {
  const existing = await takaro.variable.variableControllerSearch({
    filters: { key: [key], gameServerId: [gameServerId], moduleId: [moduleId] },
  });
  if (existing.data.data.length > 0) {
    await takaro.variable.variableControllerDelete(existing.data.data[0].id);
  }
}

export async function searchVariablesByKeyPrefix(gameServerId, moduleId, prefix) {
  // Takaro variable search doesn't support prefix; page through all and filter client-side.
  const results = [];
  let page = 0;
  const limit = 100;
  while (true) {
    const res = await takaro.variable.variableControllerSearch({
      filters: { gameServerId: [gameServerId], moduleId: [moduleId] },
      page,
      limit,
      sortBy: 'key',
      sortDirection: 'asc',
    });
    const batch = res.data.data;
    for (const v of batch) {
      if (v.key.startsWith(prefix)) results.push(v);
    }
    if (batch.length < limit) break;
    page++;
  }
  return results;
}

// ─── Today's UTC date string ──────────────────────────────────────────────────
export function todayUTC() {
  return new Date().toISOString().slice(0, 10); // "YYYY-MM-DD"
}

// ─── Player lookup by name ────────────────────────────────────────────────────
export async function findPlayerByName(gameServerId, name) {
  // Search globally by name first
  const res = await takaro.player.playerControllerSearch({
    filters: { name: [name] },
    limit: 5,
  });
  const matches = res.data.data.filter(p => p.name.toLowerCase() === name.toLowerCase());
  if (matches.length === 0) return null;

  // Verify the player is on the target gameServer to avoid cross-server name collisions
  for (const player of matches) {
    const pogRes = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
      filters: { gameServerId: [gameServerId], playerId: [player.id] },
      limit: 1,
    });
    if (pogRes.data.data.length > 0) {
      return player;
    }
  }
  return null;
}

// ─── Player lookup by gameId (in-game identifier) ────────────────────────────
export async function findPlayerByGameId(gameServerId, gameId) {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
    filters: { gameServerId: [gameServerId], gameId: [gameId] },
    limit: 1,
  });
  if (res.data.data.length === 0) return null;
  const pog = res.data.data[0];
  // Fetch the player record for name and id
  const playerRes = await takaro.player.playerControllerGetOne(pog.playerId);
  return { id: pog.playerId, name: playerRes.data.data.name, pog };
}

export async function findPogByPlayerId(gameServerId, playerId) {
  const res = await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
    filters: { gameServerId: [gameServerId], playerId: [playerId] },
    limit: 1,
  });
  if (res.data.data.length === 0) return null;
  return res.data.data[0];
}

// ─── Scorer ───────────────────────────────────────────────────────────────────

export async function checkBanAndCap(gameServerId, moduleId, playerId, config) {
  // Check ban — always throws if banned
  const banKey = `minigames_ban:${playerId}`;
  const ban = await getVariable(gameServerId, moduleId, banKey);
  if (ban !== null) {
    if (ban.expiresAt && new Date(ban.expiresAt) < new Date()) {
      // Expired ban — clean it up silently
      await deleteVariable(gameServerId, moduleId, banKey);
    } else {
      const expMsg = ban.expiresAt
        ? ` until ${new Date(ban.expiresAt).toUTCString()}`
        : ' permanently';
      throw new TakaroUserError(`You are banned from mini-games${expMsg}.`);
    }
  }

  const cap = config.dailyPointsCapPerPlayer ?? 0;
  if (cap === 0) return { remainingToday: Infinity };

  const windowKey = `minigames_window:${playerId}:${todayUTC()}`;
  const window = await getVariable(gameServerId, moduleId, windowKey);
  const earned = window ? (window.earned ?? 0) : 0;
  const remaining = cap - earned;
  // Do NOT throw when cap is hit — return remainingToday: 0 so callers can still
  // participate in live rounds (they just won't earn any points). Async puzzles
  // can choose to inform the player using this value.
  return { remainingToday: Math.max(remaining, 0) };
}

export async function recordPlay(gameServerId, moduleId, playerId, game) {
  // Increment play count regardless of win/loss outcome.
  const statsKey = `minigames_stats:${playerId}`;
  const stats = await getVariable(gameServerId, moduleId, statsKey) ?? {
    totalPoints: 0,
    gamesPlayed: 0,
    biggestScore: { points: 0, game: null, at: null },
    perGame: {},
    streaks: { wordle: { current: 0, best: 0, lastSolvedDate: null } },
  };
  stats.gamesPlayed = (stats.gamesPlayed ?? 0) + 1;
  if (!stats.perGame[game]) stats.perGame[game] = { points: 0, plays: 0, wins: 0 };
  stats.perGame[game].plays = (stats.perGame[game].plays ?? 0) + 1;
  await setVariable(gameServerId, moduleId, statsKey, stats);
}

export async function awardPoints({ gameServerId, moduleId, pog, game, points, config, playerName }) {
  const { remainingToday } = await checkBanAndCap(gameServerId, moduleId, pog.playerId, config);

  // Apply boost tier
  const boostResult = checkPermission(pog, 'MINIGAMES_BOOST');
  const tier = Math.min(boostResult ? (boostResult.count ?? 0) : 0, 4);
  const multiplier = 1 + tier * 0.25;
  const boostedPoints = Math.round(points * multiplier);

  // Clip to daily cap (0 when cap is exhausted)
  const actualPoints = remainingToday === Infinity ? boostedPoints : Math.min(boostedPoints, remainingToday);
  // Full cap: player earned nothing because daily limit was already at 0
  const cappedByDaily = actualPoints === 0 && boostedPoints > 0;
  // Partial cap: player earned something but less than they would have without the cap
  const clippedByDaily = !cappedByDaily && boostedPoints > actualPoints && remainingToday < boostedPoints;

  // Update daily window only if points were earned
  if (actualPoints > 0) {
    const windowKey = `minigames_window:${pog.playerId}:${todayUTC()}`;
    const window = await getVariable(gameServerId, moduleId, windowKey) ?? { earned: 0 };
    window.earned = (window.earned ?? 0) + actualPoints;
    await setVariable(gameServerId, moduleId, windowKey, window);
  }

  // Update lifetime stats — wins always increment regardless of cap; points only if earned
  const statsKey = `minigames_stats:${pog.playerId}`;
  const stats = await getVariable(gameServerId, moduleId, statsKey) ?? {
    totalPoints: 0,
    gamesPlayed: 0,
    biggestScore: { points: 0, game: null, at: null },
    perGame: {},
    streaks: { wordle: { current: 0, best: 0, lastSolvedDate: null } },
  };

  stats.totalPoints = (stats.totalPoints ?? 0) + actualPoints;

  if (!stats.perGame[game]) stats.perGame[game] = { points: 0, plays: 0, wins: 0 };
  stats.perGame[game].points += actualPoints;
  // wins always increments — a cap-exhausted win still counts as a win on leaderboards
  stats.perGame[game].wins = (stats.perGame[game].wins ?? 0) + 1;

  if (actualPoints > 0 && actualPoints > (stats.biggestScore?.points ?? 0)) {
    stats.biggestScore = { points: actualPoints, game, at: new Date().toISOString() };
  }

  await setVariable(gameServerId, moduleId, statsKey, stats);

  // Currency conversion — skip if no points earned
  let currencyPaid = 0;
  let currencyPending = 0;
  let currencyUnclear = 0;
  if (actualPoints > 0) {
    const rate = config.pointsToCurrencyRate ?? 0;
    if (rate > 0) {
      const amount = Math.round(actualPoints * rate);
      if (amount > 0) {
        const result = await payCurrencyOrOwe(gameServerId, moduleId, pog.playerId, amount);
        if (result === 'paid') currencyPaid = amount;
        else if (result === 'owed') currencyPending = amount;
        else currencyUnclear = amount;
      }
    }
  }

  // Big score event — only fires when actual points were earned
  if (actualPoints > 0) {
    const threshold = config.bigScoreThreshold ?? 500;
    if (actualPoints >= threshold) {
      // Use provided playerName, or fall back to fetching from Takaro, or generic label
      let displayName = playerName ?? pog.player?.name;
      if (!displayName) {
        try {
          const playerRes = await takaro.player.playerControllerGetOne(pog.playerId);
          displayName = playerRes.data.data.name;
        } catch {
          displayName = 'A player';
        }
      }
      await sendBroadcast(gameServerId, `BIG SCORE! ${displayName} just scored ${actualPoints} points in ${game}!`);
    }
  }

  return { actualPoints, currencyPaid, currencyPending, currencyUnclear, newTotal: stats.totalPoints, boostedPoints, multiplier, cappedByDaily, clippedByDaily };
}

export async function updateWordleStreak(gameServerId, moduleId, playerId, solved) {
  const statsKey = `minigames_stats:${playerId}`;
  const stats = await getVariable(gameServerId, moduleId, statsKey) ?? {
    totalPoints: 0, gamesPlayed: 0,
    biggestScore: { points: 0, game: null, at: null },
    perGame: {},
    streaks: { wordle: { current: 0, best: 0, lastSolvedDate: null } },
  };
  if (!stats.streaks) stats.streaks = { wordle: { current: 0, best: 0, lastSolvedDate: null } };
  if (!stats.streaks.wordle) stats.streaks.wordle = { current: 0, best: 0, lastSolvedDate: null };

  const today = todayUTC();
  const streak = stats.streaks.wordle;

  if (solved) {
    // Extend streak only if we haven't already solved today
    if (streak.lastSolvedDate !== today) {
      // Check if yesterday was the last solve (consecutive)
      const yesterday = new Date();
      yesterday.setUTCDate(yesterday.getUTCDate() - 1);
      const yesterdayStr = yesterday.toISOString().slice(0, 10);
      if (streak.lastSolvedDate === yesterdayStr || streak.lastSolvedDate === null) {
        streak.current = (streak.current ?? 0) + 1;
      } else {
        streak.current = 1; // streak broken
      }
      streak.best = Math.max(streak.best ?? 0, streak.current);
      streak.lastSolvedDate = today;
    }
  } else {
    // Failed today's puzzle — streak resets only if we haven't solved it yet
    if (streak.lastSolvedDate !== today) {
      streak.current = 0;
    }
  }

  await setVariable(gameServerId, moduleId, statsKey, stats);
}

// ─── Live round fire helpers ──────────────────────────────────────────────────

export function fisherYatesShuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export async function getActiveRound(gameServerId, moduleId) {
  return await getVariable(gameServerId, moduleId, 'minigames_active_round');
}

/** Starts a round. Create-only: when two fires race, the second one fails instead of overwriting the first. */
export async function setActiveRound(gameServerId, moduleId, round) {
  try {
    await takaro.variable.variableControllerCreate({
      key: 'minigames_active_round', value: JSON.stringify(round), gameServerId, moduleId,
    });
  } catch (err) {
    if (await getActiveRound(gameServerId, moduleId)) {
      throw new TakaroUserError('A live round is already active! Use /minigamesskiproundnow to cancel it first.');
    }
    throw err;
  }
}

export async function clearActiveRound(gameServerId, moduleId) {
  await deleteVariable(gameServerId, moduleId, 'minigames_active_round');
}

// ─── Content bank lazy-create helpers ────────────────────────────────────────

export async function getContentBank(gameServerId, moduleId, key, defaultShape) {
  const existing = await getVariable(gameServerId, moduleId, key);
  if (existing !== null) return existing;
  // Lazy-create empty
  await setVariable(gameServerId, moduleId, key, defaultShape);
  return defaultShape;
}

// ─── Admin warning helper ─────────────────────────────────────────────────────

export async function warnAdminEmptyBank(gameServerId, moduleId, missingKeys) {
  if (missingKeys.length === 0) return;
  const warnKey = 'minigames_admin_warned_empty_bank';
  const today = todayUTC();
  const warned = await getVariable(gameServerId, moduleId, warnKey) ?? { date: null, keys: [] };

  const newKeys = missingKeys.filter(k => warned.date !== today || !warned.keys.includes(k));
  if (newKeys.length === 0) return;

  await setVariable(gameServerId, moduleId, warnKey, { date: today, keys: [...new Set([...warned.keys, ...newKeys])] });
  await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
    message: `[miniGames] Admin notice: content bank(s) are empty - no puzzle for today. Missing variable keys: ${newKeys.join(', ')}. Paste word lists / questions via the Takaro UI Variables tab.`,
    opts: {},
  });
}

// ─── Normalise answer for comparison ──────────────────────────────────────────

export function normaliseAnswer(s) {
  if (s === null || s === undefined) return '';
  return String(s).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

// ─── Math race expression generator ──────────────────────────────────────────

export function generateMathProblem() {
  const ops = ['+', '-', '*', '/'];
  for (let attempt = 0; attempt < 50; attempt++) {
    const useThreeOperands = Math.random() < 0.5;
    let expr, result;

    if (!useThreeOperands) {
      const a = rand(2, 30);
      const b = rand(2, 30);
      const op = ops[Math.floor(Math.random() * ops.length)];
      if (op === '/') {
        if (b === 0 || a % b !== 0) continue;
        result = a / b;
      } else if (op === '+') { result = a + b; }
      else if (op === '-') { result = a - b; }
      else { result = a * b; }
      expr = `${a} ${opSymbol(op)} ${b}`;
    } else {
      const a = rand(2, 20);
      const b = rand(2, 20);
      const c = rand(2, 20);
      const op1 = ops[Math.floor(Math.random() * ops.length)];
      const op2 = ops[Math.floor(Math.random() * ops.length)];
      // Compute left-to-right (simplified, no precedence ambiguity via display)
      let left;
      if (op1 === '/') { if (a % b !== 0) continue; left = a / b; }
      else if (op1 === '+') { left = a + b; }
      else if (op1 === '-') { left = a - b; }
      else { left = a * b; }

      if (op2 === '/') { if (left % c !== 0) continue; result = left / c; }
      else if (op2 === '+') { result = left + c; }
      else if (op2 === '-') { result = left - c; }
      else { result = left * c; }
      expr = `${a} ${opSymbol(op1)} ${b} ${opSymbol(op2)} ${c}`;
    }

    if (!Number.isInteger(result)) continue;
    if (result < -500 || result > 10000) continue;
    return { expr, result };
  }
  // Fallback: simple addition
  const a = rand(10, 99);
  const b = rand(10, 99);
  return { expr: `${a} + ${b}`, result: a + b };
}

function rand(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function opSymbol(op) {
  return op === '*' ? 'x' : op;
}

// ─── Shared live-round fire logic ─────────────────────────────────────────────
// Called by both fireLiveRound cronjob and minigamesfirenow command.
// forcedGame: optional string to force a specific game; if omitted, picks randomly.
// onNoGames: callback(reason) when no game can be started (cronjob logs; command throws).
// Returns the round object that was written, or null if skipped.

/** One line of plain chat text: no line breaks, no emoji or other characters outside the basic plane. */
export function chatSafe(text) {
  return String(text ?? '')
    .replace(/[\p{Extended_Pictographic}\u{10000}-\u{10FFFF}\u200D\u20E3\uFE0F]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function newRoundId() {
  return `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

const REACTION_TOKENS_LIST = ['!first', '!go', '!grab', '!now', '!claim'];

export async function buildAndFireLiveRound(gameServerId, moduleId, config, forcedGame) {
  const games = config.games ?? {};
  const liveGames = ['trivia', 'scramble', 'mathrace', 'reactionrace'].filter(g => games[g] !== false);

  let game;
  if (forcedGame) {
    if (!['trivia', 'scramble', 'mathrace', 'reactionrace'].includes(forcedGame)) {
      throw new TakaroUserError(`Unknown live game: "${forcedGame}". Valid: trivia, scramble, mathrace, reactionrace`);
    }
    if (games[forcedGame] === false) {
      throw new TakaroUserError(`Game "${forcedGame}" is disabled in config.`);
    }
    game = forcedGame;
  } else {
    if (liveGames.length === 0) return null;
    game = liveGames[Math.floor(Math.random() * liveGames.length)];
  }

  const id = newRoundId();
  const answerWindowSec = config.liveRoundAnswerWindowSec ?? 60;
  const expiresAt = new Date(Date.now() + answerWindowSec * 1000).toISOString();
  let round;

  if (game === 'mathrace') {
    const { expr, result } = generateMathProblem();
    round = { id, game, prompt: expr, answer: result, answerType: 'number', startedAt: new Date().toISOString(), expiresAt };
    await setActiveRound(gameServerId, moduleId, round);
    await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
      message: `MATH: ${expr} = ? - /answer <number> (${answerWindowSec}s)`,
      opts: {},
    });

  } else if (game === 'scramble') {
    const bank = await getContentBank(gameServerId, moduleId, 'minigames_content_wordlist', { words: [] });
    const words = (bank.words ?? []).filter(w => /^[a-z]+$/.test(w) && w.length >= 4);
    if (words.length === 0) {
      await warnAdminEmptyBank(gameServerId, moduleId, ['minigames_content_wordlist']);
      return null;
    }
    const word = words[Math.floor(Math.random() * words.length)].toLowerCase();
    let scrambled = word;
    for (let i = 0; i < 5 && scrambled === word; i++) {
      scrambled = fisherYatesShuffle(word.split('')).join('');
    }
    round = { id, game, prompt: scrambled.toUpperCase(), answer: word, answerType: 'text', startedAt: new Date().toISOString(), expiresAt };
    await setActiveRound(gameServerId, moduleId, round);
    await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
      message: `SCRAMBLE: ${scrambled.toUpperCase()} - /answer <word> (${answerWindowSec}s)`,
      opts: {},
    });

  } else if (game === 'reactionrace') {
    const token = REACTION_TOKENS_LIST[Math.floor(Math.random() * REACTION_TOKENS_LIST.length)];
    round = { id, game, prompt: token, answer: token, answerType: 'rawchat', startedAt: new Date().toISOString(), expiresAt };
    await setActiveRound(gameServerId, moduleId, round);
    await takaro.gameserver.gameServerControllerSendMessage(gameServerId, {
      message: `REACTION: first to type ${token} in chat wins! (${answerWindowSec}s)`,
      opts: {},
    });

  } else if (game === 'trivia') {
    let questionData = null;

    if (config.triviaQuestionSource !== 'custom') {
      try {
        let url = 'https://opentdb.com/api.php?amount=1';
        const categories = config.triviaApiCategory ?? ['any'];
        const nonAnyCategories = categories.filter(c => c !== 'any');
        if (nonAnyCategories.length > 0) {
          const catKey = nonAnyCategories[Math.floor(Math.random() * nonAnyCategories.length)];
          const catId = OPENTDB_CATEGORIES[catKey];
          if (catId) url += `&category=${catId}`;
        }
        if (config.triviaApiDifficulty && config.triviaApiDifficulty !== 'any') url += `&difficulty=${config.triviaApiDifficulty}`;
        if (config.triviaApiType && config.triviaApiType !== 'any') url += `&type=${config.triviaApiType}`;

        const response = await takaro.axios.get(url);
        if (response.data?.response_code === 0 && response.data?.results?.length > 0) {
          const q = response.data.results[0];
          questionData = {
            question: decodeHtmlEntities(q.question),
            answer: decodeHtmlEntities(q.correct_answer),
            incorrectAnswers: (q.incorrect_answers ?? []).map(decodeHtmlEntities),
            type: q.type === 'boolean' ? 'boolean' : 'multiple',
          };
        }
      } catch (apiErr) {
        console.error(`miniGames: OpenTDB fetch failed, falling back to custom bank. Error: ${apiErr}`);
      }
    }

    if (!questionData) {
      const bank = await getContentBank(gameServerId, moduleId, 'minigames_content_trivia', { questions: [] });
      const questions = bank.questions ?? [];
      if (questions.length === 0) {
        await warnAdminEmptyBank(gameServerId, moduleId, ['minigames_content_trivia']);
        return null;
      }
      const q = questions[Math.floor(Math.random() * questions.length)];
      if (q.options && typeof q.answerIndex === 'number') {
        questionData = {
          question: q.question,
          answer: q.options[q.answerIndex],
          incorrectAnswers: q.options.filter((_, i) => i !== q.answerIndex),
          type: 'multiple',
        };
      } else {
        questionData = {
          question: q.question,
          answer: q.answer,
          incorrectAnswers: q.incorrectAnswers ?? [],
          type: q.incorrectAnswers?.length > 0 ? 'multiple' : 'text',
        };
      }
    }

    // Content comes from admins or OpenTDB: keep it one line and free of emoji for 7D2D chat.
    questionData.question = chatSafe(questionData.question);
    questionData.answer = chatSafe(questionData.answer);
    questionData.incorrectAnswers = (questionData.incorrectAnswers ?? []).map(chatSafe).filter(Boolean);
    if (!questionData.question || !questionData.answer) {
      console.error('miniGames: trivia question or answer is empty after cleaning (emoji only?), skipping this round');
      return null;
    }

    let displayedOptions = null;
    let announcement;
    if (questionData.type === 'boolean') {
      displayedOptions = ['True', 'False'];
      announcement = [`TRIVIA: ${questionData.question}`, `/answer true or /answer false (${answerWindowSec}s)`];
    } else if (questionData.type === 'multiple' && questionData.incorrectAnswers?.length > 0) {
      const allOptions = fisherYatesShuffle([questionData.answer, ...questionData.incorrectAnswers]);
      displayedOptions = allOptions;
      announcement = [`TRIVIA: ${questionData.question}`, `Options: ${allOptions.join(', ')} - /answer <choice> (${answerWindowSec}s)`];
    } else {
      announcement = [`TRIVIA: ${questionData.question} - /answer <your guess> (${answerWindowSec}s)`];
    }

    round = {
      id,
      game,
      prompt: questionData.question,
      answer: questionData.answer,
      answerType: 'text',
      displayedOptions,
      startedAt: new Date().toISOString(),
      expiresAt,
    };
    await setActiveRound(gameServerId, moduleId, round);
    // Every line must arrive (question + options): let it throw like the other games.
    for (const line of announcement) {
      await takaro.gameserver.gameServerControllerSendMessage(gameServerId, { message: line, opts: {} });
    }
  }

  return round ?? null;
}

// ─── Atomic gates (exactly-once) ──────────────────────────────────────────────
// variableControllerIncrement is atomic: of several concurrent callers only one sees 1.

const GATE_TTL_MS = 60 * 60 * 1000;
// A round whose winner/settler crashed mid-way is force-cleared this long after its deadline.
export const STUCK_ROUND_GRACE_MS = 3 * 60 * 1000;

export async function takeGate(gameServerId, moduleId, key, ttlMs = GATE_TTL_MS) {
  const res = await takaro.variable.variableControllerIncrement({
    key,
    amount: 1,
    gameServerId,
    moduleId,
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
  });
  return Number(res.data.data.value) === 1;
}

/** Unique id of a live round. Rounds from 1.0.0 have no id; their start time is unique enough. */
export function roundKey(round) {
  return String(round?.id ?? round?.startedAt ?? 'none');
}

/**
 * Every change of a live round (a win, a word, a number, a pass, the end) claims the next step slot.
 * Only one caller gets a slot, so a round changes one step at a time and pays exactly once.
 */
export async function takeRoundSlot(gameServerId, moduleId, round, step) {
  // The gate must outlive the round it guards (a classic round can be open longer than an hour).
  const endsAt = new Date(round.hardEndAt ?? round.expiresAt ?? 0).getTime();
  const ttl = Math.max(GATE_TTL_MS, (Number.isFinite(endsAt) ? endsAt - Date.now() : 0) + GATE_TTL_MS);
  return takeGate(gameServerId, moduleId, `minigames_slot:${roundKey(round)}:${step}`, ttl);
}

// Party step locks expire after 15 minutes instead of outliving the whole round (up to 2 hours), so a
// long busy round keeps far fewer lock variables around. A lock can only be re-used after it expired, so
// a caller must never act on a copy of the round that old: callers whose read is over a minute old back
// off (before and after taking the lock). Reusing an expired lock would need a lock holder to hang for
// 14+ minutes between taking its lock and writing, far beyond Takaro's function time limit.
const PARTY_SLOT_TTL_MS = 15 * 60 * 1000;
const PARTY_MAX_READ_AGE_MS = 60 * 1000;

export function isFreshRead(row) {
  return Date.now() - (row.readAt ?? 0) <= PARTY_MAX_READ_AGE_MS;
}

/** takeRoundSlot for party rounds: 15-min lock, refused when this caller's copy of the round is too old. */
export async function takePartySlot(gameServerId, moduleId, row, step) {
  if (!isFreshRead(row)) {
    console.error(`miniGames: ${row.round.game} step ${step} skipped, this caller read the round too long ago`);
    return false;
  }
  const key = `minigames_slot:${roundKey(row.round)}:${step}`;
  if (!(await takeGate(gameServerId, moduleId, key, PARTY_SLOT_TTL_MS))) return false;
  if (!isFreshRead(row)) {
    // Give the lock back so the round doesn't freeze. Safe: if this step was already written, fresh
    // callers work on the next step anyway.
    console.error(`miniGames: ${row.round.game} step ${step} dropped, this caller read the round too long ago`);
    await releaseGate(gameServerId, moduleId, key);
    return false;
  }
  return true;
}

/** The active round together with its variable id and when it was read, or null. */
export async function getActiveRoundRow(gameServerId, moduleId) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { key: ['minigames_active_round'], gameServerId: [gameServerId], moduleId: [moduleId] },
  });
  const row = res.data.data[0];
  if (!row) return null;
  try {
    return { id: row.id, round: JSON.parse(row.value), readAt: Date.now() };
  } catch {
    return null;
  }
}

/** Writes a round back to its own row. Never re-creates a round that was cleared meanwhile. */
export async function updateActiveRoundRow(rowId, round) {
  await takaro.variable.variableControllerUpdate(rowId, { value: JSON.stringify(round) });
}

export async function deleteRowById(rowId) {
  try {
    await takaro.variable.variableControllerDelete(rowId);
    return true;
  } catch (err) {
    console.error(`miniGames: could not delete variable ${rowId}: ${err?.message ?? err}`);
    return false;
  }
}

// ─── Currency: pay or book as owed ────────────────────────────────────────────

const OWED_KEY = 'minigames_owed';

async function bumpOwed(gameServerId, moduleId, playerId, amount) {
  const res = await takaro.variable.variableControllerIncrement({ key: OWED_KEY, amount, gameServerId, moduleId, playerId });
  return Number(res.data.data.value);
}

/** True when an API error proves the request was refused (4xx other than 408/409) or never sent. */
function surelyNotApplied(err) {
  const status = Number(err?.response?.status ?? err?.status);
  if (Number.isFinite(status) && status > 0) return status >= 400 && status < 500 && ![408, 409].includes(status);
  return ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(err?.code);
}

/**
 * Pays currency. Returns 'paid', 'owed' (refused for sure: booked, the closeLiveRound cron retries it) or
 * 'unknown' (may have gone through: logged for a human, never retried so it can't pay twice).
 */
export async function payCurrencyOrOwe(gameServerId, moduleId, playerId, amount) {
  if (!(amount > 0)) return 'paid';
  try {
    await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(gameServerId, playerId, { currency: amount });
    return 'paid';
  } catch (err) {
    if (!surelyNotApplied(err)) {
      // Timeout or 5xx: the server may have paid already. Retrying could pay twice, so leave it to a human.
      console.error(`miniGames: CHECK BY HAND: paying ${amount} currency to player ${playerId} may or may not have gone through: ${err?.message ?? err}`);
      return 'unknown';
    }
    console.error(`miniGames: paying ${amount} to ${playerId} failed (${err?.message ?? err}), booking it as owed`);
  }
  try {
    await bumpOwed(gameServerId, moduleId, playerId, amount);
    return 'owed';
  } catch (err) {
    console.error(`miniGames: CHECK BY HAND: LOST ${amount} currency for player ${playerId}, pay by hand: ${err?.message ?? err}`);
    return 'unknown';
  }
}

/** Retries owed payouts. Takes the amount off first: a parallel run sees a negative value and backs off. */
export async function payOwed(gameServerId, moduleId) {
  const rows = [];
  for (let page = 0; page < 50; page++) {
    const res = await takaro.variable.variableControllerSearch({
      filters: { key: [OWED_KEY], gameServerId: [gameServerId], moduleId: [moduleId] },
      limit: 100,
      page,
    });
    rows.push(...res.data.data);
    if (res.data.data.length < 100) break;
  }
  for (const row of rows) {
    const amount = Math.floor(Number(row.value) || 0);
    if (amount <= 0 || !row.playerId) continue;
    const left = await bumpOwed(gameServerId, moduleId, row.playerId, -amount);
    if (left < 0) {
      await bumpOwed(gameServerId, moduleId, row.playerId, amount);
      continue;
    }
    try {
      await takaro.playerOnGameserver.playerOnGameServerControllerAddCurrency(gameServerId, row.playerId, { currency: amount });
      console.log(`miniGames: paid ${amount} owed currency to ${row.playerId}`);
    } catch (err) {
      const status = Number(err?.response?.status ?? err?.status);
      if (surelyNotApplied(err) && status !== 404) {
        console.error(`miniGames: owed payout to ${row.playerId} failed again: ${err?.message ?? err}`);
        await bumpOwed(gameServerId, moduleId, row.playerId, amount);
      } else {
        console.error(`miniGames: CHECK BY HAND: owed payout of ${amount} to player ${row.playerId} may or may not have gone through: ${err?.message ?? err}`);
      }
    }
  }
}

// ─── Points penalty (hot potato) ──────────────────────────────────────────────

/** Takes points off a player's lifetime stats (never below 0). Currency is never taken. Returns points removed. */
export async function deductPoints(gameServerId, moduleId, playerId, game, points) {
  if (!(points > 0)) return 0;
  const statsKey = `minigames_stats:${playerId}`;
  const stats = await getVariable(gameServerId, moduleId, statsKey) ?? {
    totalPoints: 0,
    gamesPlayed: 0,
    biggestScore: { points: 0, game: null, at: null },
    perGame: {},
    streaks: { wordle: { current: 0, best: 0, lastSolvedDate: null } },
  };
  const removed = Math.min(points, Math.max(stats.totalPoints ?? 0, 0));
  stats.totalPoints = (stats.totalPoints ?? 0) - removed;
  if (!stats.perGame) stats.perGame = {};
  if (!stats.perGame[game]) stats.perGame[game] = { points: 0, plays: 0, wins: 0 };
  stats.perGame[game].points = Math.max((stats.perGame[game].points ?? 0) - removed, 0);
  await setVariable(gameServerId, moduleId, statsKey, stats);
  return removed;
}

// ─── Settings ─────────────────────────────────────────────────────────────────

export async function getSettingValue(gameServerId, key, fallback) {
  try {
    const res = await takaro.settings.settingsControllerGetOne(key, gameServerId);
    return res.data.data.value || fallback;
  } catch (err) {
    console.error(`miniGames: could not read setting ${key}: ${err?.message ?? err}`);
    return fallback;
  }
}

export async function sendBroadcast(gameServerId, message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(gameServerId, { message, opts: {} });
  } catch (err) {
    console.error(`miniGames: broadcast failed: ${err?.message ?? err}`);
  }
}

export async function pmGameId(gameServerId, gameId, message) {
  try {
    await takaro.gameserver.gameServerControllerSendMessage(gameServerId, { message, opts: { recipient: { gameId } } });
  } catch (err) {
    console.error(`miniGames: PM to ${gameId} failed: ${err?.message ?? err}`);
  }
}

// ═══ Party modes: word chain, counting, hot potato ═══════════════════════════
// Party modes: longer live rounds that run in the same single live-round slot as Trivia & co.
// Every change (a word, a number, a pass, the end) claims the next step slot (takeRoundSlot), so the
// round state changes one step at a time. Points are collected in the round and paid once, when the
// round ends: the end also claims a step slot, so it runs exactly once.

export const CLASSIC_LIVE_GAMES = ['trivia', 'scramble', 'mathrace', 'reactionrace'];
export const PARTY_GAMES = ['wordchain', 'counting', 'hotpotato'];
export const ALL_LIVE_GAMES = [...CLASSIC_LIVE_GAMES, ...PARTY_GAMES];

const COUNTING_RECORD_KEY = 'minigames_counting_record';
const FALLBACK_START_WORDS = ['apple', 'tiger', 'river', 'castle', 'zombie', 'forest', 'rocket', 'island', 'dragon', 'planet', 'garden', 'shovel'];
const MILESTONE_EVERY = 10;
const MAX_WORD_LENGTH = 30;

export function isPartyGame(game) {
  return PARTY_GAMES.includes(game);
}

/** Classic games are on unless set to false (1.0.0 behaviour); party modes are off unless set to true. */
export function isLiveGameEnabled(config, game) {
  const games = config.games ?? {};
  return isPartyGame(game) ? games[game] === true : games[game] !== false;
}

function clampInt(value, fallback, min, max) {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
}

export function partyConfig(config) {
  const fuseMin = clampInt(config.hotPotatoFuseMinSec, 45, 15, 1800);
  return {
    maxMinutes: clampInt(config.partyRoundMaxMinutes, 10, 2, 60),
    idleSec: clampInt(config.partyIdleTimeoutSec, 60, 15, 600),
    wordPoints: clampInt(config.pointsWordChainWord, 5, 0, 1000),
    lastBonus: clampInt(config.pointsWordChainLastBonus, 25, 0, 10000),
    minLength: clampInt(config.wordChainMinLength, 3, 2, 15),
    useWordList: config.wordChainUseWordList === true,
    countPoints: clampInt(config.pointsCountingNumber, 2, 0, 1000),
    passPoints: clampInt(config.pointsHotPotatoPass, 5, 0, 1000),
    maxPaidPasses: clampInt(config.hotPotatoMaxPaidPasses, 3, 0, 100),
    penalty: clampInt(config.hotPotatoPenalty, 30, 0, 100000),
    fuseMin,
    fuseMax: Math.max(fuseMin, clampInt(config.hotPotatoFuseMaxSec, 150, 15, 1800)),
  };
}

/** When the round ends if nobody acts: the fuse for hot potato, idle timeout or max length for chains. */
export function roundDeadline(round) {
  if (round.game === 'hotpotato') return new Date(round.explodeAt).getTime();
  const idle = new Date(round.lastMoveAt).getTime() + round.idleSec * 1000;
  return Math.min(idle, new Date(round.hardEndAt).getTime());
}

function addScore(round, playerId, name, points) {
  const s = round.scores[playerId] ?? { name, points: 0, moves: 0 };
  s.name = name;
  s.points += points;
  s.moves += 1;
  round.scores[playerId] = s;
}

async function prefixOf(gameServerId) {
  return getSettingValue(gameServerId, 'commandPrefix', '/');
}

// ─── Players ──────────────────────────────────────────────────────────────────

async function isEligible(gameServerId, moduleId, config, pog) {
  if (!pog || !checkPermission(pog, 'MINIGAMES_PLAY')) return false;
  try {
    await checkBanAndCap(gameServerId, moduleId, pog.playerId, config);
    return true;
  } catch {
    return false;
  }
}

/** Online players who may play: { playerId, gameId, name }. */
async function eligibleOnlinePlayers(gameServerId, moduleId, config) {
  const pogs = (await takaro.playerOnGameserver.playerOnGameServerControllerSearch({
    filters: { gameServerId: [gameServerId], online: [true] },
    limit: 100,
  })).data.data;
  if (pogs.length === 0) return [];
  const players = (await takaro.player.playerControllerSearch({
    filters: { id: pogs.map((p) => p.playerId) },
    limit: 100,
  })).data.data;
  const names = new Map(players.map((p) => [p.id, p.name]));
  const out = [];
  for (const pog of pogs) {
    if (await isEligible(gameServerId, moduleId, config, pog)) {
      out.push({ playerId: pog.playerId, gameId: pog.gameId, name: names.get(pog.playerId) ?? pog.gameId });
    }
  }
  return out;
}

/** Exact (case-insensitive) name first, then a unique partial match. */
function pickByName(candidates, query) {
  const needle = String(query ?? '').trim().toLowerCase();
  const exact = candidates.filter((c) => String(c.name).toLowerCase() === needle);
  if (exact.length === 1) return exact[0];
  const partial = candidates.filter((c) => String(c.name).toLowerCase().includes(needle));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    const names = partial.slice(0, 5).map((c) => c.name).join(', ');
    throw new TakaroUserError(`More than one player matches "${query}": ${names}. Please type more of the name.`);
  }
  throw new TakaroUserError(`No online player who can play matches "${query}".`);
}

// ─── Firing ───────────────────────────────────────────────────────────────────

/**
 * Fires a live round: a random enabled game, or forcedGame. Used by the fireLiveRound cron and
 * /minigamesfirenow. Returns the round, or null when nothing could start.
 */
export async function fireAnyLiveRound(gameServerId, moduleId, config, forcedGame) {
  let game = forcedGame;
  if (forcedGame) {
    if (!ALL_LIVE_GAMES.includes(forcedGame)) {
      throw new TakaroUserError(`Unknown live game: "${forcedGame}". Valid: ${ALL_LIVE_GAMES.join(', ')}`);
    }
    if (!isLiveGameEnabled(config, forcedGame)) {
      throw new TakaroUserError(`Game "${forcedGame}" is disabled in config.`);
    }
    return startLiveGame(gameServerId, moduleId, config, forcedGame, true);
  }
  // Random pick; when a game can't start (e.g. hot potato with 1 player), try the others.
  let left = ALL_LIVE_GAMES.filter((g) => isLiveGameEnabled(config, g));
  while (left.length > 0) {
    game = left[Math.floor(Math.random() * left.length)];
    let round;
    try {
      round = await startLiveGame(gameServerId, moduleId, config, game, false);
    } catch (err) {
      if (err instanceof TakaroUserError) {
        console.log(`miniGames: no live round fired: ${err.message}`);
        return null;
      }
      throw err;
    }
    if (round) return round;
    left = left.filter((g) => g !== game);
  }
  return null;
}

async function startLiveGame(gameServerId, moduleId, config, game, forced) {
  if (!isPartyGame(game)) return buildAndFireLiveRound(gameServerId, moduleId, config, game);
  if (game === 'wordchain') return startWordChain(gameServerId, moduleId, config);
  if (game === 'counting') return startCounting(gameServerId, moduleId, config);
  return startHotPotato(gameServerId, moduleId, config, forced);
}

function baseRound(game, pc) {
  const now = new Date();
  return {
    id: newRoundId(),
    game,
    startedAt: now.toISOString(),
    hardEndAt: new Date(now.getTime() + pc.maxMinutes * 60000).toISOString(),
    idleSec: pc.idleSec,
    lastMoveAt: now.toISOString(),
    step: 0,
    scores: {},
    lastPlayerId: null,
    lastPlayerName: null,
  };
}

async function loadWordList(gameServerId, moduleId) {
  const bank = await getContentBank(gameServerId, moduleId, 'minigames_content_wordlist', { words: [] });
  return (bank.words ?? []).map((w) => String(w).toLowerCase()).filter((w) => /^[a-z]+$/.test(w));
}

async function startWordChain(gameServerId, moduleId, config) {
  const pc = partyConfig(config);
  const list = (await loadWordList(gameServerId, moduleId)).filter((w) => w.length >= Math.max(pc.minLength, 4));
  const pool = list.length > 0 ? list : FALLBACK_START_WORDS;
  const start = pool[Math.floor(Math.random() * pool.length)];
  const round = {
    ...baseRound('wordchain', pc),
    words: [start],
    nextLetter: start[start.length - 1],
    minLength: pc.minLength,
    wordPoints: pc.wordPoints,
    lastBonus: pc.lastBonus,
    useWordList: pc.useWordList,
  };
  round.expiresAt = new Date(roundDeadline(round)).toISOString();
  await setActiveRound(gameServerId, moduleId, round);
  await sendBroadcast(gameServerId, `WORD CHAIN! First word: ${start.toUpperCase()}. Next word must start with ${round.nextLetter.toUpperCase()}.`);
  await sendBroadcast(gameServerId, `Type words in chat, each starting with the last letter of the word before. No repeats, not twice in a row. Ends after ${pc.idleSec}s without a word.`);
  return round;
}

async function startCounting(gameServerId, moduleId, config) {
  const pc = partyConfig(config);
  const round = { ...baseRound('counting', pc), count: 0, countPoints: pc.countPoints };
  round.expiresAt = new Date(roundDeadline(round)).toISOString();
  await setActiveRound(gameServerId, moduleId, round);
  const record = await getVariable(gameServerId, moduleId, COUNTING_RECORD_KEY);
  const recordNote = record?.count ? ` Server record: ${record.count}.` : '';
  await sendBroadcast(gameServerId, `COUNTING! Count up together in chat: type 1, the next player types 2, and so on.${recordNote}`);
  await sendBroadcast(gameServerId, `One number per message, not twice in a row. A wrong number breaks the chain. Ends after ${pc.idleSec}s without a number.`);
  return round;
}

async function startHotPotato(gameServerId, moduleId, config, forced) {
  const pc = partyConfig(config);
  const players = await eligibleOnlinePlayers(gameServerId, moduleId, config);
  if (players.length < 2) {
    if (forced) throw new TakaroUserError('Hot potato needs at least 2 online players who can play mini-games.');
    console.log('miniGames: hot potato needs 2 eligible online players, skipping');
    return null;
  }
  const holder = players[Math.floor(Math.random() * players.length)];
  const fuseSec = pc.fuseMin + Math.floor(Math.random() * (pc.fuseMax - pc.fuseMin + 1));
  const round = {
    ...baseRound('hotpotato', pc),
    holderId: holder.playerId,
    holderName: holder.name,
    holderGameId: holder.gameId,
    explodeAt: new Date(Date.now() + fuseSec * 1000).toISOString(),
    passes: {},
    fuseMinSec: pc.fuseMin,
    passPoints: pc.passPoints,
    maxPaidPasses: pc.maxPaidPasses,
    penalty: pc.penalty,
  };
  round.hardEndAt = round.explodeAt;
  round.expiresAt = round.explodeAt;
  await setActiveRound(gameServerId, moduleId, round);
  const prefix = await prefixOf(gameServerId);
  await sendBroadcast(gameServerId, `HOT POTATO! ${holder.name} is holding it and the fuse is burning.`);
  await sendBroadcast(gameServerId, `Holder: pass it on with ${prefix}potato <player>. Whoever holds it when it blows loses ${pc.penalty} points.`);
  return round;
}

// ─── Chat moves (word chain + counting) ──────────────────────────────────────

/** Handles one chat line during a word chain or counting round. row = { id, round }. */
export async function handlePartyChat({ gameServerId, moduleId, config, player, msg, row }) {
  const { round } = row;
  const text = String(msg ?? '').trim().toLowerCase();
  if (round.game === 'wordchain') {
    if (!/^[a-z]+$/.test(text) || text.length > MAX_WORD_LENGTH) return;
  } else if (round.game === 'counting') {
    if (!/^\d{1,9}$/.test(text)) return;
  } else {
    return;
  }

  if (Date.now() >= roundDeadline(round)) {
    await settlePartyRound({ gameServerId, moduleId, config, row, reason: 'timeout' });
    return;
  }
  // Normal chat that happens to be one word: only words with the right first letter are moves.
  if (round.game === 'wordchain' && text[0] !== round.nextLetter) return;
  // The number that was just counted: someone typed it at the same moment and lost the race. Not a mistake.
  if (round.game === 'counting' && round.count > 0 && Number(text) === round.count) return;

  const pog = await findPogByPlayerId(gameServerId, player.id);
  if (!(await isEligible(gameServerId, moduleId, config, pog))) return;
  const pm = (message) => pmGameId(gameServerId, pog.gameId, message);

  if (round.lastPlayerId === player.id) {
    await pm(round.game === 'wordchain'
      ? 'You played the last word. Let someone else go next.'
      : 'You counted the last number. Wait for someone else to count.');
    return;
  }

  if (round.game === 'wordchain') {
    if (text.length < round.minLength) {
      await pm(`Words need at least ${round.minLength} letters.`);
      return;
    }
    if (round.words.includes(text)) {
      await pm(`${text.toUpperCase()} was already used in this chain.`);
      return;
    }
    if (round.useWordList) {
      const list = await loadWordList(gameServerId, moduleId);
      if (list.length > 0 && !list.includes(text)) {
        await pm(`${text.toUpperCase()} is not in this server's word list.`);
        return;
      }
    }
  }

  const step = round.step + 1;
  if (!(await takePartySlot(gameServerId, moduleId, row, step))) return; // someone else moved first
  if (Date.now() >= roundDeadline(round)) {
    await settlePartyRound({ gameServerId, moduleId, config, row, reason: 'timeout', slotTaken: true });
    return;
  }

  if (round.game === 'counting' && Number(text) !== round.count + 1) {
    await settlePartyRound({
      gameServerId, moduleId, config, row, reason: 'broken', slotTaken: true,
      breaker: { name: player.name, typed: Number(text), needed: round.count + 1 },
    });
    return;
  }

  const next = { ...round, scores: { ...round.scores }, step, lastPlayerId: player.id, lastPlayerName: player.name, lastMoveAt: new Date().toISOString() };
  let milestone = null;
  if (round.game === 'wordchain') {
    next.words = [...round.words, text];
    next.nextLetter = text[text.length - 1];
    addScore(next, player.id, player.name, round.wordPoints);
    const played = next.words.length - 1;
    if (played % MILESTONE_EVERY === 0) milestone = `WORD CHAIN: ${played} words! Next letter: ${next.nextLetter.toUpperCase()}.`;
  } else {
    next.count = round.count + 1;
    addScore(next, player.id, player.name, round.countPoints);
    if (next.count % MILESTONE_EVERY === 0) milestone = `COUNTING: ${next.count}! Keep going.`;
  }
  next.expiresAt = new Date(roundDeadline(next)).toISOString();

  try {
    await updateActiveRoundRow(row.id, next);
  } catch (err) {
    // We hold the next step slot, so nobody else can move: end the round now and pay what was earned.
    console.error(`miniGames: ${round.game} move by ${player.id} not saved, ending the round: ${err?.message ?? err}`);
    await settlePartyRound({ gameServerId, moduleId, config, row, reason: 'error', slotTaken: true });
    return;
  }
  if (milestone) await sendBroadcast(gameServerId, milestone);
}

// ─── Hot potato pass ──────────────────────────────────────────────────────────

/** /potato [player]: status, or pass the potato on. */
export async function passPotato({ gameServerId, moduleId, config, pog, player, targetQuery }) {
  const row = await getActiveRoundRow(gameServerId, moduleId);
  const round = row?.round;
  const prefix = await prefixOf(gameServerId);
  if (!round || round.game !== 'hotpotato') {
    throw new TakaroUserError('There is no hot potato going around right now.');
  }
  if (Date.now() >= roundDeadline(round)) {
    await settlePartyRound({ gameServerId, moduleId, config, row, reason: 'exploded' });
    throw new TakaroUserError('Too late, the potato just blew up!');
  }
  if (!targetQuery) {
    await pog.pm(`${round.holderName} holds the hot potato. The holder passes it with ${prefix}potato <player>.`);
    return;
  }
  if (round.holderId !== player.id) {
    throw new TakaroUserError(`You don't hold the potato, ${round.holderName} does.`);
  }
  await checkBanAndCap(gameServerId, moduleId, player.id, config);

  const candidates = (await eligibleOnlinePlayers(gameServerId, moduleId, config)).filter((p) => p.playerId !== player.id);
  if (candidates.length === 0) throw new TakaroUserError('Nobody else online can catch the potato.');
  const target = pickByName(candidates, targetQuery);

  // The player lookup can be slow on big servers: work from a fresh copy of the round.
  const freshRow = await getActiveRoundRow(gameServerId, moduleId);
  if (!freshRow || freshRow.id !== row.id || freshRow.round.id !== round.id
    || freshRow.round.step !== round.step || freshRow.round.holderId !== player.id) {
    throw new TakaroUserError('The potato already moved. Try again.');
  }
  return finishPass({ gameServerId, moduleId, config, pog, player, prefix, target, row: freshRow });
}

async function finishPass({ gameServerId, moduleId, config, pog, player, prefix, target, row }) {
  const { round } = row;
  const step = round.step + 1;
  if (!(await takePartySlot(gameServerId, moduleId, row, step))) {
    throw new TakaroUserError('The potato already moved. Try again.');
  }
  if (Date.now() >= roundDeadline(round)) {
    // The fuse ran out while we looked up players: it blows in the passer's hands.
    await settlePartyRound({ gameServerId, moduleId, config, row, reason: 'exploded', slotTaken: true });
    throw new TakaroUserError('Too late, the potato just blew up!');
  }

  const next = { ...round, scores: { ...round.scores }, passes: { ...round.passes }, step };
  // passes = scoring passes per player. Bounce-back passes and passes over the per-round cap score
  // nothing (stops two players farming points by tossing it back and forth).
  const scoredSoFar = next.passes[player.id] ?? 0;
  const bounceBack = target.playerId === round.lastPlayerId;
  const scores = !bounceBack && scoredSoFar < round.maxPaidPasses;
  if (scores) {
    next.passes[player.id] = scoredSoFar + 1;
    addScore(next, player.id, player.name, round.passPoints);
  }
  next.lastPlayerId = player.id;
  next.lastPlayerName = player.name;
  next.lastMoveAt = new Date().toISOString();
  next.holderId = target.playerId;
  next.holderName = target.name;
  next.holderGameId = target.gameId;

  try {
    await updateActiveRoundRow(row.id, next);
  } catch (err) {
    console.error(`miniGames: potato pass by ${player.id} not saved, ending the round: ${err?.message ?? err}`);
    await settlePartyRound({ gameServerId, moduleId, config, row, reason: 'error', slotTaken: true });
    throw new TakaroUserError('Something went wrong, the potato round ended without a penalty.');
  }
  await sendBroadcast(gameServerId, `${player.name} tossed the hot potato to ${target.name}! ${target.name}: ${prefix}potato <player> to get rid of it.`);
  if (!scores && round.passPoints > 0) {
    await pog.pm(bounceBack ? 'Passing it straight back scores no points.' : `You already scored ${round.maxPaidPasses} passes this round.`);
  }
}

// ─── Holder leaves ────────────────────────────────────────────────────────────

/** The potato holder disconnected: the potato jumps to a random eligible online player, or the round ends without penalty. */
export async function potatoHolderLeft({ gameServerId, moduleId, config, playerId }) {
  const row = await getActiveRoundRow(gameServerId, moduleId);
  const round = row?.round;
  if (!round || round.game !== 'hotpotato' || round.holderId !== playerId) return;
  if (Date.now() >= roundDeadline(round)) return; // the cron blows it up as usual
  if (!(await takePartySlot(gameServerId, moduleId, row, round.step + 1))) return;
  const candidates = (await eligibleOnlinePlayers(gameServerId, moduleId, config)).filter((p) => p.playerId !== playerId);
  if (candidates.length === 0) {
    await settlePartyRound({ gameServerId, moduleId, config, row, reason: 'left', slotTaken: true });
    return;
  }
  const target = candidates[Math.floor(Math.random() * candidates.length)];
  const next = {
    ...round, step: round.step + 1, holderId: target.playerId, holderName: target.name, holderGameId: target.gameId,
    lastPlayerId: null, lastPlayerName: null, lastMoveAt: new Date().toISOString(),
  };
  // The new holder always gets at least the minimum fuse, so leaving can't dump the boom on someone.
  const minExplode = Date.now() + (round.fuseMinSec ?? 45) * 1000;
  if (new Date(round.explodeAt).getTime() < minExplode) {
    next.explodeAt = new Date(minExplode).toISOString();
    next.hardEndAt = next.explodeAt;
    next.expiresAt = next.explodeAt;
  }
  try {
    await updateActiveRoundRow(row.id, next);
  } catch (err) {
    console.error(`miniGames: potato hand-over after ${playerId} left not saved, ending the round: ${err?.message ?? err}`);
    await settlePartyRound({ gameServerId, moduleId, config, row, reason: 'left', slotTaken: true });
    return;
  }
  const prefix = await prefixOf(gameServerId);
  await sendBroadcast(gameServerId, `${round.holderName} left with the hot potato! It jumps to ${target.name}. ${target.name}: ${prefix}potato <player> to get rid of it.`);
}

// ─── Ending ───────────────────────────────────────────────────────────────────

const PAYOUT_KEY_PREFIX = 'minigames_payout:';
const PAID_GATE_TTL_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * Ends a party round exactly once and pays the points collected in it.
 * Claims the next step slot (unless the caller already did). Deleting the round row is the second gate:
 * only the caller whose delete succeeds pays. Before paying, the payouts are written to a payout row,
 * so the closeLiveRound cron can finish them if this run dies halfway (each player has its own paid gate).
 * reason: timeout | broken | exploded | cancelled | left | error. Returns true when this caller ended the round.
 */
export async function settlePartyRound({ gameServerId, moduleId, config, row, reason, slotTaken = false, breaker = null }) {
  const { round } = row;
  if (!slotTaken && !(await takePartySlot(gameServerId, moduleId, row, round.step + 1))) {
    // Someone else holds the next slot. If that caller died, end the round once it is long overdue.
    if (isFreshRead(row) && Date.now() > roundDeadline(round) + STUCK_ROUND_GRACE_MS
      && await takeGate(gameServerId, moduleId, `minigames_slot:${roundKey(round)}:stuck`, 5 * 60 * 1000)) {
      console.error(`miniGames: ${round.game} round ${round.id} stuck past its deadline, ending it and paying what was earned`);
      return finishPartyRound({ gameServerId, moduleId, config, row, reason: 'error', breaker: null });
    }
    return false;
  }
  return finishPartyRound({ gameServerId, moduleId, config, row, reason, breaker });
}

async function finishPartyRound({ gameServerId, moduleId, config, row, reason, breaker }) {
  const { round } = row;
  const scores = Object.fromEntries(Object.entries(round.scores ?? {}).map(([id, s]) => [id, { ...s }]));
  const plain = reason === 'cancelled' || reason === 'error' || reason === 'left'; // no bonus, no penalty, no record
  const played = (round.words?.length ?? 1) - 1;
  const bonusTo = round.game === 'wordchain' && !plain && played > 0 && round.lastBonus > 0 && scores[round.lastPlayerId]
    ? round.lastPlayerId : null;
  if (bonusTo) scores[bonusTo].points += round.lastBonus;

  // 1. Save what everybody earned. The payout key is unique per round, so only one caller gets here.
  const entries = Object.entries(scores).map(([playerId, s]) => ({ playerId, name: s.name, points: s.points }));
  const payout = { roundId: roundKey(round), game: round.game, entries, createdAt: new Date().toISOString() };
  const endedKey = `minigames_ended:${roundKey(round)}`;
  if (await getVariable(gameServerId, moduleId, endedKey)) {
    // Already ended (its row survived a failed delete): just remove the row, never pay or penalise again.
    await deleteWithRetry(row.id);
    return true;
  }
  const payoutRowId = await createPayoutRow(gameServerId, moduleId, payout);
  if (payoutRowId && payoutRowId !== 'exists') {
    try { await takeGate(gameServerId, moduleId, endedKey, PAID_GATE_TTL_MS); } catch (err) {
      console.error(`miniGames: could not mark round ${round.id} as ended: ${err?.message ?? err}`);
    }
  }
  if (payoutRowId === 'exists') {
    // Only a caller holding this round's next slot (or its stuck gate) gets here, so the payout row is from
    // an earlier try (e.g. a create that timed out but saved). The cron pays it; just clear the round.
    await deleteWithRetry(row.id);
    return true;
  }
  if (!payoutRowId) return false;

  // 2. End the round. Points are safe in the payout row now, so a failed delete can't lose them.
  if (!(await deleteWithRetry(row.id))) {
    console.error(`miniGames: could not delete ${round.game} round ${round.id}; the stuck-round path clears it later, payouts are not repeated`);
  }

  const label = { wordchain: 'WORD CHAIN', counting: 'COUNTING', hotpotato: 'HOT POTATO' }[round.game];
  const lines = [];
  if (reason === 'cancelled') {
    lines.push(round.game === 'hotpotato' ? `HOT POTATO cancelled by an admin. ${round.holderName} got lucky.` : `${label} cancelled by an admin.`);
  } else if (reason === 'error') {
    lines.push(`${label} ended early because of a server error. Nobody loses points.`);
  } else if (reason === 'left') {
    lines.push(`HOT POTATO over: ${round.holderName} left and nobody else can catch it.`);
  } else if (round.game === 'wordchain') {
    if (played === 0) {
      lines.push('WORD CHAIN over: nobody played a word.');
    } else {
      const last = round.words[round.words.length - 1].toUpperCase();
      const bonus = bonusTo ? ` (+${round.lastBonus} bonus)` : '';
      lines.push(`WORD CHAIN over: ${played} words. Last word: ${last} by ${round.lastPlayerName}${bonus}.`);
    }
  } else if (round.game === 'counting') {
    const reached = round.count ?? 0;
    lines.push(reason === 'broken' && breaker
      ? `COUNTING broken by ${breaker.name}: typed ${breaker.typed}, needed ${breaker.needed}. The chain reached ${reached}.`
      : `COUNTING over: the chain reached ${reached}.`);
    if (reached > 0) {
      try {
        const record = await getVariable(gameServerId, moduleId, COUNTING_RECORD_KEY);
        if (!record || reached > (record.count ?? 0)) {
          const names = Object.values(scores).map((s) => s.name);
          await setVariable(gameServerId, moduleId, COUNTING_RECORD_KEY, { count: reached, at: new Date().toISOString(), players: names });
          lines.push(`New server record: ${reached}!`);
        } else {
          lines.push(`Server record: ${record.count}.`);
        }
      } catch (err) {
        console.error(`miniGames: could not update the counting record: ${err?.message ?? err}`);
      }
    }
  }

  // 3. Pay.
  const paid = await payPartyPayout({ gameServerId, moduleId, config, payout, rowId: payoutRowId });
  if (paid.length > 0) lines.push(`Points: ${paid.slice(0, 8).join(', ')}${paid.length > 8 ? ', ...' : ''}.`);

  // The penalty comes after the payouts, so the holder's own pass points from this round count too.
  if (round.game === 'hotpotato' && !plain) {
    let lost = 0;
    try {
      if (round.penalty > 0) lost = await deductPoints(gameServerId, moduleId, round.holderId, 'hotpotato', round.penalty);
      if (!scores[round.holderId]) await recordPlay(gameServerId, moduleId, round.holderId, 'hotpotato');
    } catch (err) {
      console.error(`miniGames: hot potato penalty for ${round.holderId} failed: ${err?.message ?? err}`);
    }
    lines.unshift(`BOOM! The potato blew up in ${round.holderName}'s hands. ${round.holderName} loses ${lost} points.`);
  }

  for (const line of lines) await sendBroadcast(gameServerId, line);
  console.log(`miniGames: ${round.game} round ${round.id} ended (${reason}), paid ${paid.length} players`);
  return true;
}

async function createPayoutRow(gameServerId, moduleId, payout) {
  const key = `${PAYOUT_KEY_PREFIX}${payout.roundId}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await takaro.variable.variableControllerCreate({ key, value: JSON.stringify(payout), gameServerId, moduleId });
      return res.data.data.id;
    } catch (err) {
      // Already there: another caller is ending this round (or did). Never pay twice.
      const existing = await takaro.variable.variableControllerSearch({
        filters: { key: [key], gameServerId: [gameServerId], moduleId: [moduleId] },
      }).catch(() => null);
      if (existing?.data?.data?.length > 0) return 'exists';
      console.error(`miniGames: saving payout of round ${payout.roundId} failed (try ${attempt + 1}): ${err?.message ?? err}`);
    }
  }
  return null;
}

async function deleteWithRetry(rowId) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await takaro.variable.variableControllerDelete(rowId);
      return true;
    } catch (err) {
      const status = Number(err?.response?.status ?? err?.status);
      if (status === 404) return true;
      console.error(`miniGames: deleting ${rowId} failed (try ${attempt + 1}): ${err?.message ?? err}`);
    }
  }
  return false;
}

/**
 * Pays every entry of a payout once and returns the "Name +points" notes of players paid in this run.
 * Each player has a paid gate. If paying a player fails, the gate is released and the payout row is kept,
 * so the closeLiveRound cron retries that player; the row is deleted once every player is done.
 */
async function payPartyPayout({ gameServerId, moduleId, config, payout, rowId, leftover = false }) {
  const paid = [];
  let allDone = true;
  let currencyName = null;
  for (const e of payout.entries) {
    const gateKey = `minigames_paid:${payout.roundId}:${e.playerId}`;
    const doneKey = `minigames_paidok:${payout.roundId}:${e.playerId}`;
    if (!(await takeGate(gameServerId, moduleId, gateKey, PAID_GATE_TTL_MS))) {
      if (leftover && !(await getVariable(gameServerId, moduleId, doneKey))) {
        console.error(`miniGames: CHECK BY HAND: payout of ${e.points} ${payout.game} points to player ${e.playerId} (round ${payout.roundId}) was started but never confirmed`);
      }
      continue;
    }
    let pog;
    try {
      pog = e.points > 0 ? await findPogByPlayerId(gameServerId, e.playerId) : null;
    } catch (err) {
      // Nothing was written yet: safe to retry later.
      console.error(`miniGames: ${payout.game} payout to ${e.playerId} failed before paying, retrying later: ${err?.message ?? err}`);
      allDone = false;
      await releaseGate(gameServerId, moduleId, gateKey);
      continue;
    }
    let res = null;
    if (e.points > 0 && !pog) {
      console.error(`miniGames: ${payout.game} payout of ${e.points} points skipped, player ${e.playerId} is not on this server`);
    } else if (pog) {
      try {
        res = await awardPoints({ gameServerId, moduleId, pog, game: payout.game, points: e.points, config, playerName: e.name });
      } catch (err) {
        if (err instanceof TakaroUserError) {
          console.log(`miniGames: ${payout.game} payout to ${e.playerId} skipped: ${err.message}`); // banned
        } else {
          // Part of it may be saved already; a retry could count it twice.
          console.error(`miniGames: CHECK BY HAND: ${payout.game} payout of ${e.points} points to player ${e.playerId} failed halfway: ${err?.message ?? err}`);
        }
      }
    }
    try { await takeGate(gameServerId, moduleId, doneKey, PAID_GATE_TTL_MS); } catch { /* only used for the leftover log */ }
    try { await recordPlay(gameServerId, moduleId, e.playerId, payout.game); } catch (err) {
      console.error(`miniGames: recordPlay for ${e.playerId} failed: ${err?.message ?? err}`);
    }
    if (res) {
      let note = `${e.name} +${res.actualPoints}`;
      if (res.currencyPaid > 0 || res.currencyPending > 0 || res.currencyUnclear > 0) {
        currencyName = currencyName ?? await getSettingValue(gameServerId, 'currencyName', 'currency');
        if (res.currencyPaid > 0) note += ` (${res.currencyPaid} ${currencyName})`;
        else if (res.currencyPending > 0) note += ` (${res.currencyPending} ${currencyName} pending)`;
        else note += ` (${currencyName} payout failed, tell an admin)`;
      }
      paid.push(note);
    }
  }
  if (allDone && rowId) await deleteWithRetry(rowId);
  return paid;
}

async function releaseGate(gameServerId, moduleId, key) {
  try {
    const res = await takaro.variable.variableControllerSearch({
      filters: { key: [key], gameServerId: [gameServerId], moduleId: [moduleId] },
    });
    for (const v of res.data.data) await takaro.variable.variableControllerDelete(v.id);
  } catch (err) {
    console.error(`miniGames: CHECK BY HAND: could not release ${key}, that payout will not be retried: ${err?.message ?? err}`);
  }
}

/** closeLiveRound: finishes party payouts a crashed run left behind (older than 2 minutes). */
export async function finishLeftoverPayouts(gameServerId, moduleId, config) {
  const res = await takaro.variable.variableControllerSearch({
    filters: { gameServerId: [gameServerId], moduleId: [moduleId] },
    search: { key: [PAYOUT_KEY_PREFIX] },
    limit: 20,
  });
  for (const row of res.data.data) {
    if (!row.key.startsWith(PAYOUT_KEY_PREFIX)) continue;
    let payout;
    try { payout = JSON.parse(row.value); } catch { continue; }
    const ageMs = Date.now() - new Date(payout.createdAt).getTime();
    if (ageMs < 2 * 60 * 1000) continue;
    if (ageMs > 24 * 60 * 60 * 1000) {
      // Paid gates last 2 days; stop well before they expire so nobody is ever paid twice.
      console.error(`miniGames: CHECK BY HAND: giving up on payout of round ${payout.roundId}: ${row.value}`);
      await deleteWithRetry(row.id);
      continue;
    }
    console.error(`miniGames: finishing leftover payout of round ${payout.roundId}`);
    await payPartyPayout({ gameServerId, moduleId, config, payout, rowId: row.id, leftover: true });
  }
}

// ─── Help + record ────────────────────────────────────────────────────────────

export async function countingRecord(gameServerId, moduleId) {
  return getVariable(gameServerId, moduleId, COUNTING_RECORD_KEY);
}
