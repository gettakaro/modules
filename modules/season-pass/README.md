# season-pass

A battle-pass style season for any game. Players earn **season XP** by playing, climb **tiers** and claim one
reward per tier: a **free** reward for everyone and a **premium** reward for players with the premium permission
(for example a VIP role). A season ends after a set number of days; the next season starts from zero.

It works on a fresh install with currency rewards only. Everything game specific is a setting.

## How a season runs

- **Start**: with `Keep a season running` on (default) the first season starts by itself within 5 minutes of the
  install, and a new one starts when a season runs out. Admins can also use `seasonstart [days]`.
- **End**: the `tick` cron ends a season when its time is up and broadcasts the top 3 players. `seasonend` ends it
  by hand; the season then stays off until `seasonstart`.
- **No season running**: no XP is counted and players are told so.
- **After the end**: rewards a player reached can still be claimed for `Claim window after a season` days (default 7).
  Up to 6 ended seasons can be inside their claim window at once: `passclaim` pays all of them, oldest first.
  **Rule:** the window is fixed when the season starts and is never longer than 5 times the season's length (a
  1-day season gets at most 5 days). If 6 ended seasons are still open at that moment, the new season gets **no**
  claim window: the start broadcast and `pass` tell players to claim before it ends. An older season is never
  closed inside its announced window.
- **A season keeps its own rules**: XP per tier, the number of tiers, the reward table and the claim window are
  copied into the season when it starts. Changing those settings applies from the **next** season, so an ended
  season never pays by new numbers and its claim window never moves. (A very big reward table is kept in its own
  `sp_rules:<season>` row.)
- Progress is stored per season. Ending a season deletes nothing: the old rows expire by themselves two days after
  the claim window is over.

## Season XP

| Source | Default | Setting |
|---|---|---|
| Playtime | 10 XP per 10-minute block (everyone online when the block ends) | `playtimeXp`, `playtimeMinutes` |
| Mob kill | 2 XP | `mobKillXp`, `killEntityFilter` |
| PvP kill | 25 XP, same victim again after 30 minutes | `pvpKillXp`, `pvpRepeatCooldownMinutes`, `killLogPattern` |
| First login of the day | 50 XP | `dailyLoginXp` |

- Set an amount to `0` to switch a source off.
- **Daily limit**: 1000 XP per player per day (`dailyXpCap`, `0` = no limit). The day starts at `dayResetHourUtc`.
- **XP multiplier**: the permission `SEASON_PASS_XP_MULTIPLIER` with count 2 doubles earned XP (at most 10). The
  daily limit still applies.
- Self-kills never count. Chat text never counts as a kill (see "Games").

## Tiers and rewards

- `xpPerTier` (500) and `tierCount` (20): tier 3 needs 1500 XP.
- Every tier pays `freeCurrency` (100) to everyone and `premiumCurrency` (250) to premium players.
- `Custom tier rewards` gives a tier its own rewards: currency and/or items for the free and the premium track. A
  row replaces both default rewards of that tier. Defaults: tier 10 = 500 / 1000, tier 20 = 1000 / 2500.
- Items use the item picker; item codes such as `minecraft:diamond` work too. `quality` is optional (7 Days to Die).
- A player who gets the premium permission mid-season can claim the premium rewards of all tiers already reached.

## Commands

| Command | Who | What |
|---|---|---|
| `pass` | players | Tier, XP, XP to the next tier, time left, today's XP, rewards to claim |
| `passclaim` | players | Claims every reward reached and not claimed yet (10 per command). Retries items that failed before |
| `passrewards [page]` | players | Free and premium reward of every tier, 5 per page |
| `passtop [page]` | players | The top 25 of the season, 5 per page, plus your own tier and XP |
| `seasonstart [days]` | admins | Starts a season. Refused while one is running |
| `seasonend` | admins | Ends the season now and announces the top players |
| `passxp <player> <amount>` | admins | Gives season XP; a negative amount removes XP (never below 0) |

## Permissions

| Permission | For |
|---|---|
| `SEASON_PASS_USE` | Take part. Only checked when the setting `Only players with the 'use' permission` is on; by default every player takes part |
| `SEASON_PASS_PREMIUM` | Claim the premium track |
| `SEASON_PASS_XP_MULTIPLIER` | Count = XP multiplier |
| `SEASON_PASS_MANAGE` | `seasonstart`, `seasonend`, `passxp` |

## Rewards are paid at most once

- Tiers are claimed in order. Each player has one atomic claim counter per season and track; `passclaim` moves it
  to the next tier that has a reward **before** anything is paid, and only pays when the counter landed exactly
  there. A tier can never be paid twice, also when the command is sent twice quickly.
- One `passclaim` per player runs at a time: the lock lasts longer than a command can run. The counter is the
  second guard when two commands still meet.
- A command stops after 30 seconds, so `passclaim` starts no new payout after 15 seconds (and pays at most 10
  rewards per command). What is left is not claimed yet: the player is told to type the command again.
- A claimed tier is never handed back. Currency or items Takaro clearly refused are **saved** and delivered with the
  next `passclaim` (10 saved rewards per command), however often that takes. A saved reward waits at most 30 days.
- A saved reward is marked before it is delivered and removed after. If a run stops in between, the mark stays:
  the reward is not delivered a second time, the player is told to ask an admin and the log names the variable.
- No clear answer (a timeout): the reward stays claimed and is logged, because paying again could pay twice. The
  player is told to ask an admin.
- Economy switched off: the tier is still claimed and its items are given. Its currency is added to one saved
  amount per player, season and track (`sp_owed:*`, one row that adds up) and paid by the first `passclaim` after
  the economy is on again. The player is told the amount and how long it is kept: until 2 days after that
  season's claim window, then it is gone. When it is paid, the amount is first moved into a saved reward marked
  "paying", so a run that stops in between leaves a row the next claim reports (`UNPAID?`). If the amount cannot
  be saved at all, the tier is handed back and the player is told to try again.
- XP and the daily limit are atomic counters: a kill and the playtime cron at the same moment lose nothing.
- Admin log lines to search for: `UNPAID` (a reward that could not be delivered or saved), `UNPAID?` (check by hand)
  and `UNCLEAR`.

## Variables

A domain holds a limited number of variables, so the module keeps few rows per player: one XP counter and one
claim counter per track per season. Per server there are two more rows: the season state and a small leaderboard
(`sp_top`, the best 25 players), so `passtop` and the end-of-season announcement never read every player's row.
The leaderboard may be a little behind while XP comes in; the XP itself is never lost. The daily-limit, daily-login and PvP-cooldown rows expire within a day or less.

## Games

- **All games**: playtime, daily login, currency rewards, commands.
- **Mob kills** need a game that sends `entity-killed` events.
- **PvP kills**: from the `player-death` event when the game reports the attacker. 7 Days to Die only writes PvP
  kills to the server log; `PvP kill log pattern` reads that line (both players must be online and their names
  unique). The default pattern is 7 Days to Die's line (`GMSG: Player 'A' killed by 'B'`, alone or after the log's
  timestamp) and **only runs on 7 Days to Die servers**. On another game set your own pattern, anchored with `^`
  and `$`; the log line must contain `killed by`. Chat lines and command echoes never count, with any pattern.
- **Items** need a game that can give items. When it cannot, the items stay saved and the player gets a clear message.
- 7 Days to Die also reports chat lines as log lines (gettakaro/takaro#8099). This module ignores log lines and
  events that carry chat text, and the daily limit bounds what any fake event could earn.
