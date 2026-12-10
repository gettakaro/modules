# mini-games

Daily puzzles (Wordle, Hangman, Hot/Cold), live chat rounds (Trivia, Scramble, Math race, Reaction race) and
party rounds (Word chain, Counting, Hot potato).

## Party rounds (new in 1.1.0)

Party rounds are live rounds too: the `fireLiveRound` cron picks them at random next to Trivia & co., and
admins can start one with `/minigamesfirenow wordchain|counting|hotpotato`. Only one live round runs at a time.

They are **off by default**. Switch them on under `games` (`wordchain`, `counting`, `hotpotato`).

| Mode | How to play | Points |
|---|---|---|
| **Word chain** | Type a word in chat that starts with the last letter of the previous word. No repeats, not twice in a row. Ends after `partyIdleTimeoutSec` without a word, or after `partyRoundMaxMinutes`. | `pointsWordChainWord` per word, `pointsWordChainLastBonus` for the last word |
| **Counting** | Count up together in chat (1, 2, 3...), one number per message, not twice in a row. A wrong number breaks the chain. Best chain = server record. | `pointsCountingNumber` per number |
| **Hot potato** | A random online player holds the potato. The holder passes it with `/potato <player>` (full names with spaces work). A random fuse (`hotPotatoFuseMinSec`..`hotPotatoFuseMaxSec`) ends it. `/potato` alone shows the holder. | `pointsHotPotatoPass` per pass (max `hotPotatoMaxPaidPasses` per player, passing straight back scores nothing). The holder at the boom loses `hotPotatoPenalty` lifetime points (never below 0, currency is never taken) |

- Points from a party round are paid **once, when the round ends**, through the normal points path: boost
  tiers, daily cap and `pointsToCurrencyRate` all apply.
- `/minigamesskiproundnow` on a party round pays the points already earned, without end bonus or penalty.
- Leaderboards: `/minigamestop wordchain|counting|hotpotato`.
- Set `wordChainUseWordList` to only accept words from the `minigames_content_wordlist` variable.
- If the potato holder disconnects, the potato jumps to a random online player, who always gets at least the minimum fuse.
- An untouched potato blows at the first `closeLiveRound` tick (every minute) after its fuse; a pass after
  the fuse blows it at once.

## External requests

When `triviaQuestionSource` is `api` (the default), live Trivia rounds fetch questions from the public
[Open Trivia Database](https://opentdb.com). The module therefore makes outbound HTTPS requests to `opentdb.com`
from Takaro. If a request fails, the module falls back to the custom question bank.

Set `triviaQuestionSource` to `custom` to use only your own question bank and make no external requests.

## Changelog

### 1.1.0
- New party rounds: **Word chain**, **Counting** (with a server record) and **Hot potato** (`/potato`). Off by default.
- Every live round now pays **exactly once**: two correct answers at the same moment, or an answer racing the
  close cron, can no longer both win.
- A refused currency payout is booked as owed and retried by the `closeLiveRound` cron. A payout that may have gone through (timeout, 5xx) is logged as `CHECK BY HAND` and never retried, so it can't pay twice.
- All in-game messages are 7D2D-safe: no emoji, no line breaks (one message per line). Wordle feedback is now text: `[A]` right spot, `(A)` wrong spot, `a` not in the word.
- Config fields have titles. Existing 1.0.0 configs keep working unchanged.

### 1.0.0
- First version.
