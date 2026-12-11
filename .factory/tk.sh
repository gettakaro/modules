#!/usr/bin/env bash
# The body of bin/tk, the exercise step's only door to the Takaro environment (.factory/env.sh).
# env.sh up and reset write bin/tk as a header of this instance's values (API, KEY_FILE,
# REQUEST_LOG, GS, PERSONA, PLAYER, PLAYER_GAME_ID, CURSOR, FACTS) followed by everything below the
# marker line. It is not run from here.
#
# tk never holds the Domain Key: it reads it at call time from KEY_FILE, the runner's copy in the
# instance's secrets/ directory, which exists from up until down, and hands it to curl as a config on
# a file descriptor. The exercise step is read-only (no Write tool, no redirects), so tk does its own
# I/O: --save <name> writes the command, its output and its exit code as a new file of the step's
# evidence directory. Every Takaro request tk makes is also logged to REQUEST_LOG (the environment's
# factory-requests.jsonl, docs/CONTRACTS.md section 20, Request log).
# --- tk ---
set -uo pipefail

usage() {
  cat >&2 <<'EOF'
tk chat <message>                 send <message> as the simulated player (a command such as "/shop 1"),
                                  wait until the commands and hooks it starts have finished, then print
                                  them (result, reason, logs), the messages the player got meanwhile and
                                  the player's balance before and after
tk api <METHOD> <path> [<json>]   one Takaro API request (GET POST PUT PATCH DELETE; <path> starts with
                                  /, the host is fixed); prints the HTTP status first, then the answer;
                                  exit 0 for any answer, 4xx and 5xx too (read the status)
tk balance                        the player's currency on the simulated server
tk messages                       every message the player got since the environment came up
tk facts                          the ids of this environment (server, persona, player, module)
--save <name>, first or last on any of them, also writes the command line, its output and exit code
to <name>, a new file (A-Z a-z 0-9 . _ -) in the evidence directory $FACTORY_ARTIFACTS_DIR.
Every call ends with "tk: exit <n>" on stderr.
EOF
  exit 2
}

fail() { echo "tk: $*" >&2; exit 2; }

key=
load_key() {
  [[ -r $KEY_FILE ]] || fail "cannot read the Takaro key at $KEY_FILE: the environment has been brought down (or its secrets removed); tk works only during the step the environment was brought up for"
  key=$(tr -d '[:space:]' <"$KEY_FILE")
  [[ -n $key ]] || fail "the Takaro key file $KEY_FILE is blank"
}

# req METHOD PATH [BODY] sets $status and $body, logs the request and keeps under ~5 requests a second.
status='' body=''
req() {
  local out
  local args=(-sS -g --path-as-is --max-time 60 -X "$1" "$API$2" -H 'Content-Type: application/json' -w '\n%{http_code}')
  if [[ $# -ge 3 ]]; then
    out=$(printf '%s' "$3" | curl -K <(printf 'header = "Authorization: Bearer %s"\n' "$key") "${args[@]}" --data-binary @-) ||
      fail "$1 $2: no answer from $API"
  else
    out=$(curl -K <(printf 'header = "Authorization: Bearer %s"\n' "$key") "${args[@]}") || fail "$1 $2: no answer from $API"
  fi
  status=${out##*$'\n'}
  body=${out%$'\n'*}
  jq -nc --argjson ts "$(date +%s%3N)" --arg m "$1" --arg p "${2%%\?*}" --argjson s "$status" \
    '{ts: $ts, method: $m, path: $p, status: $s}' >>"$REQUEST_LOG"
  sleep 0.2
}

call() {
  req "$@"
  [[ $status -lt 400 ]] || fail "$1 $2: HTTP $status: ${body:0:600}"
}

balance() {
  call GET "/gameserver/$GS/player/$PLAYER"
  jq -r '.data.currency' <<<"$body"
}

# messages SEQ prints the messages sent to the player (or to everyone) after event SEQ.
messages() {
  local after=$1 all='[]'
  while :; do
    call GET "/simulator/events?gameServerId=$GS&direction=inbound&type=sendMessage&sinceSeq=$after&limit=50"
    all=$(jq -c --argjson all "$all" --argjson after "$after" '$all + [.data[] | select(.seq > $after)]' <<<"$body")
    [[ $(jq '.data | length' <<<"$body") -eq 50 ]] || break
    after=$(jq '.data[-1].seq' <<<"$body")
  done
  jq -r --arg me "$PLAYER_GAME_ID" '
    [.[] | select(.payload.recipientGameId == null or .payload.recipientGameId == $me)]
    | "messages to the player: \(length)",
      (.[] | "- \(.createdAt) \(if .payload.recipientGameId then "whisper" else "to everyone" end): \(.payload.message)")' <<<"$all"
}

# executions_since TIME prints the JSON array of simulator executions created since TIME.
executions_since() {
  call GET "/simulator/executions?since=$1&limit=50"
  jq -c '.data' <<<"$body"
}

chat() {
  [[ $# -eq 1 && -n $1 ]] || usage
  load_key
  local seq since before new sig last='' n started note='' bal0 bal1
  call GET "/simulator/events/cursor?gameServerId=$GS"
  seq=$(jq -r '.data.seq' <<<"$body")
  since=$(date -u -d '-30 seconds' +%Y-%m-%dT%H:%M:%S.000Z)
  before=$(executions_since "$since" | jq -c '[.[].id]') || exit 2
  bal0=$(balance) || exit 2
  call POST /simulator/players/chat "$(jq -nc --arg gs "$GS" --arg p "$PERSONA" --arg m "$1" '{gameServerId: $gs, personaId: $p, message: $m}')"
  echo "sent as the player: $1"
  started=$SECONDS
  while :; do
    sleep 1
    new=$(executions_since "$since" | jq -c --argjson b "$before" '[.[] | select(.id as $i | $b | index($i) | not)]') || exit 2
    n=$(jq length <<<"$new")
    sig=$(jq -c '[.[] | [.id, .status]]' <<<"$new")
    if ((n > 0)) && jq -e 'all(.status == "finished")' <<<"$new" >/dev/null && [[ $sig == "$last" ]]; then break; fi
    last=$sig
    if ((n == 0 && SECONDS - started >= 20)); then note="no command or hook ran within 20 s"; break; fi
    if ((SECONDS - started >= 90)); then note="still pending after 90 s"; break; fi
  done
  echo "executions: $n${note:+ ($note)}"
  jq -r '
    def detail: if type == "object" then (.args // []) | if length > 0 then tojson else "" end
      elif . == null then "" elif type == "string" then gsub("\n\\s*"; " | ") else tojson end;
    .[] |
    "- \(.kind) \(.component.name) of module \(.module.name): \(.status), success \(.result.success | if . == null then "unknown" else tostring end)",
    (if .result.reason then "  reason: \(.result.reason)" else empty end),
    (.result.logs // [] | .[] | "  log: \(.msg)" + (.details | detail | if . == "" then "" else " " + .[0:600] end))' <<<"$new"
  messages "$seq"
  bal1=$(balance) || exit 2
  echo "balance: $bal0 before, $bal1 after"
}

api() {
  [[ $# -eq 2 || $# -eq 3 ]] || usage
  local method=${1^^} path=$2
  case $method in GET | POST | PUT | PATCH | DELETE) ;; *) fail "method $1 is refused: GET, POST, PUT, PATCH or DELETE" ;; esac
  local route=${path%%\?*} rule
  # The path is sent as written (curl --path-as-is), so what is checked here is what Takaro routes.
  [[ $route =~ ^/[A-Za-z0-9_-] && $route != *//* && $route != *%* && $path != *[[:space:]\\#]* ]] ||
    fail "path $path is refused: one leading /, then names of letters, digits, _ and -; no //, %, \\, # or white space"
  [[ /$route/ != */./* && /$route/ != */../* ]] || fail "path $path is refused: no . or .. segments"
  route=${route,,}
  route=${route%/}
  rule=
  if [[ $method == DELETE && ($route =~ ^/gameserver/[^/]+$ || $route == /simulator/*) ]] ||
    [[ $method != GET && $route == /simulator/gameserver* ]]; then
    rule="it would break the simulated server or its player"
  elif [[ $route == /apikey* ]]; then
    rule="API keys are not the exercise's to manage"
  elif [[ $method != GET && $route == /feature-flags* ]]; then
    rule="feature flags are the environment's"
  fi
  [[ -z $rule ]] || fail "$method $path is refused: $rule"
  [[ $# -eq 2 ]] || jq -e . >/dev/null 2>&1 <<<"$3" || fail "the body is not JSON: $3"
  load_key
  if [[ $# -eq 3 ]]; then
    req "$method" "$path" "$3"
  else
    req "$method" "$path"
  fi
  echo "HTTP $status"
  jq . 2>/dev/null <<<"$body" || printf '%s\n' "$body"
}

main() {
  local verb=${1:-}
  [[ -n $verb ]] || usage
  shift
  case $verb in
    facts) [[ $# -eq 0 ]] || usage; jq . <<<"$FACTS"; return ;;
    help | -h | --help) usage ;;
  esac
  case $verb in
    chat) chat "$@" ;;
    api) api "$@" ;;
    balance) [[ $# -eq 0 ]] || usage; load_key; balance=$(balance) || exit 2; echo "balance: $balance" ;;
    messages) [[ $# -eq 0 ]] || usage; load_key; messages "$CURSOR" ;;
    *) usage ;;
  esac
}

save=
if [[ ${1:-} == --save ]]; then
  [[ $# -ge 3 ]] || usage
  save=$2
  shift 2
elif [[ $# -ge 3 && ${*: -2:1} == --save ]]; then
  save=${*: -1}
  set -- "${@:1:$#-2}"
fi

if [[ -z $save ]]; then
  (main "$@")
  code=$?
  echo "tk: exit $code" >&2
  exit "$code"
fi

dir=${FACTORY_ARTIFACTS_DIR:-}
[[ -n $dir && -d $dir && ! -L $dir ]] || fail "FACTORY_ARTIFACTS_DIR is not an existing directory; --save writes only into the exercise step's evidence directory"
[[ $save =~ ^[A-Za-z0-9._-]+$ && $save != . && $save != .. ]] || fail "--save $save is refused: a bare file name of A-Z a-z 0-9 . _ -"
out=$dir/$save
(set -C && : >"$out") 2>/dev/null || fail "$out already exists; pick another name"
tmp=$(mktemp -d) || exit 2
(main "$@") >"$tmp/stdout" 2>"$tmp/stderr"
code=$?
cat "$tmp/stdout"
cat "$tmp/stderr" >&2
{
  printf '$ tk'
  printf ' %q' "$@"
  printf '\n# %s; Takaro API %s; simulated server %s; player %s (persona %s)\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$API" "$GS" "$PLAYER" "$PERSONA"
  echo '--- stdout'
  cat "$tmp/stdout"
  echo '--- stderr'
  cat "$tmp/stderr"
  echo "--- exit $code"
} >>"$out"
rm -rf "$tmp"
echo "tk: exit $code (recorded in $out)" >&2
exit "$code"
