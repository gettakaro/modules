#!/usr/bin/env bash
# Environment `takaro` (factory.env/v1, docs/CONTRACTS.md section 20 of Factory): the changed module
# installed on a simulated game server of a real Takaro staging domain, with one simulated player.
# Nothing runs locally between verbs: every verb talks to the Takaro API with curl and exits.
#
#   env.sh up <app-dir> <state-dir>   make sure the domain has the simulator flag, economy on, the
#                                     simulated server $SERVER_NAME (identified) and the persona
#                                     $PERSONA_NAME (connected); uninstall every module installation on
#                                     that server, delete its shop listings, set the player's currency
#                                     to 0 and empty its inventory; push every changed module (below)
#                                     and install it on the server; write bin/tk; print
#                                     {"urls":{"api":...},"facts":{...},"bins":{"tk":"bin/tk"},"timings":{...}}
#   env.sh health <state-dir>         exit 0 when GET /me answers and the server is identified
#   env.sh reset <state-dir>          the same as up, from the app dir up recorded (the runner has
#                                     replaced its content with the next round's workspace), after
#                                     removing the modules the round before pushed; prints the same JSON
#   env.sh down <state-dir>           uninstall and delete the modules up or reset pushed and delete the
#                                     server's shop listings; idempotent. Without the key (the reaper's
#                                     down gets no FACTORY_SECRET_ variable) it only cleans the state dir.
#
# The Domain Key comes only from the file named by $FACTORY_SECRET_TAKARO_DOMAIN_KEY_FILE (the
# runner's copy in <instance>/secrets/, kept until down). It is sent to curl as a config on a file
# descriptor, never as an argument, and is written nowhere: bin/tk holds the path of that copy and
# reads it at call time.
#
# Changed modules: this script runs from the runner's copy of the run's base commit (<instance>/src),
# so the base tree is the directory above .factory/. A module is changed when modules/<dir>/ of the
# app dir is new or differs from the base's in any file. That holds for a bug fix, a feature and a
# new module alike; the registry is not consulted, since the change regenerates it. Each is imported
# as "factory-<name>" (Takaro's built-in modules own names like economyUtils, and the prefix marks
# what this script may delete) and its module.json version is installed with config {}.
#
# The domain is a throwaway one reserved for Factory, and the trigger runs one run at a time: the
# simulated server is this environment's alone, so up uninstalls everything on it and down and
# reset delete every listing on it.
set -euo pipefail

API=https://api.k8s.takaro.dev
SERVER_NAME=factory-sim
PERSONA_NAME=factory-p1
MODULE_PREFIX=factory-

base=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

die() { echo "env.sh: $*" >&2; exit 1; }

key=
load_key() {
  local f=${FACTORY_SECRET_TAKARO_DOMAIN_KEY_FILE:-}
  if [[ -z $f || ! -r $f ]]; then
    echo "env.sh: no readable FACTORY_SECRET_TAKARO_DOMAIN_KEY_FILE; declare secrets: [TAKARO_DOMAIN_KEY] and allow it in the runner config" >&2
    exit 11
  fi
  key=$(tr -d '[:space:]' <"$f")
  [[ -n $key ]] || { echo "env.sh: the Takaro key file is blank" >&2; exit 11; }
}

# req METHOD PATH [BODY | @FILE] sets $status and $body; the Takaro API allows about 5 requests a second.
status='' body=''
req() {
  local out data=${3:-}
  local args=(-sS --max-time 60 -X "$1" "$API$2" -H 'Content-Type: application/json' -w '\n%{http_code}')
  if [[ $data == @* ]]; then
    out=$(curl -K <(printf 'header = "Authorization: Bearer %s"\n' "$key") "${args[@]}" --data-binary "@${data#@}")
  elif [[ -n $data ]]; then
    out=$(printf '%s' "$data" | curl -K <(printf 'header = "Authorization: Bearer %s"\n' "$key") "${args[@]}" --data-binary @-)
  else
    out=$(curl -K <(printf 'header = "Authorization: Bearer %s"\n' "$key") "${args[@]}")
  fi
  status=${out##*$'\n'}
  body=${out%$'\n'*}
  sleep 0.2
}

# call is req that fails on an HTTP error, naming the request and the start of the answer.
call() {
  req "$@"
  [[ $status -lt 400 ]] || die "$1 $2: HTTP $status: ${body:0:600}"
}

ensure_domain() {
  call GET /me
  echo "env.sh: domain $(jq -r '.data.domain' <<<"$body")" >&2
  call PUT /feature-flags/simulator '{"enabled":true}'
  call POST /settings/economyEnabled '{"value":"true"}'
}

# ensure_server sets $gs to the domain's simulated server (one per domain), creating it when there is
# none, and waits until it is identified.
gs=
ensure_server() {
  req GET /simulator/gameserver
  gs=
  [[ $status -ge 400 ]] || gs=$(jq -r '.data.gameServer.id // empty' <<<"$body")
  if [[ -z $gs ]]; then
    call POST /simulator/gameserver "$(jq -nc --arg n "$SERVER_NAME" '{name: $n}')"
    gs=$(jq -r '.data.gameServer.id' <<<"$body")
    echo "env.sh: created simulated server $gs" >&2
  fi
  local state
  for _ in $(seq 60); do
    call GET /simulator/gameserver
    state=$(jq -r '.data.status.observedState // empty' <<<"$body")
    [[ $state == identified ]] && return 0
    sleep 2
  done
  die "simulated server $gs is not identified after 2 minutes (state: ${state:-unknown})"
}

# ensure_player sets $persona, $player and $player_game_id: the persona $PERSONA_NAME (created when
# missing), connected to the server, and its player record.
persona='' player='' player_game_id=''
ensure_player() {
  call GET /simulator/personas
  persona=$(jq -r --arg n "$PERSONA_NAME" '[.data[] | select(.name == $n)][0].id // empty' <<<"$body")
  if [[ -z $persona ]]; then
    call POST /simulator/personas "$(jq -nc --arg n "$PERSONA_NAME" '{name: $n}')"
    persona=$(jq -r '.data.id' <<<"$body")
  fi
  call GET /simulator/personas
  player_game_id=$(jq -r --arg id "$persona" '.data[] | select(.id == $id) | .gameId' <<<"$body")
  call POST /simulator/players/connect "$(jq -nc --arg gs "$gs" --arg p "$persona" '{gameServerId: $gs, personaIds: [$p]}')"
  for _ in $(seq 30); do
    call POST /gameserver/player/search "$(jq -nc --arg gs "$gs" --arg g "$player_game_id" '{filters: {gameServerId: [$gs], gameId: [$g]}}')"
    player=$(jq -r '.data[0].playerId // empty' <<<"$body")
    [[ -n $player ]] && return 0
    sleep 1
  done
  die "persona $PERSONA_NAME ($persona) has no player on server $gs after 30 s"
}

uninstall_all() {
  local m
  call POST /module/installation/search "$(jq -nc --arg gs "$gs" '{filters: {gameserverId: [$gs]}, limit: 100}')"
  for m in $(jq -r '.data[].moduleId' <<<"$body"); do
    echo "env.sh: uninstalling module $m from $gs" >&2
    call DELETE "/module/$m/gameserver/$gs/installation"
  done
}

delete_listings() {
  local id ids
  for _ in $(seq 20); do
    call POST /shop/listing/search "$(jq -nc --arg gs "$gs" '{filters: {gameServerId: [$gs]}, limit: 100}')"
    ids=$(jq -r '.data[].id' <<<"$body")
    [[ -n $ids ]] || return 0
    for id in $ids; do
      echo "env.sh: deleting shop listing $id" >&2
      call DELETE "/shop/listing/$id"
    done
  done
  die "shop listings of server $gs are still there after 20 rounds of deleting"
}

reset_player() {
  call POST "/gameserver/$gs/player/$player/currency" '{"currency":0}'
  call POST /simulator/inventory/set "$(jq -nc --arg gs "$gs" --arg p "$persona" '{gameServerId: $gs, personaIds: [$p], items: []}')"
}

# delete_module NAME deletes the domain's module called NAME, if any (its installations go with it).
delete_module() {
  local id
  call POST /module/search "$(jq -nc --arg n "$1" '{filters: {name: [$n]}}')"
  for id in $(jq -r --arg n "$1" '.data[] | select(.name == $n) | .id' <<<"$body"); do
    echo "env.sh: deleting module $1 ($id)" >&2
    call DELETE "/module/$id"
  done
}

changed_modules() {
  local d n
  for d in "$app"/modules/*/; do
    n=$(basename "$d")
    [[ -f $d/module.json ]] || continue
    if [[ ! -d $base/modules/$n ]] || ! diff -rq -x node_modules "$base/modules/$n" "$d" >/dev/null; then
      echo "$n"
    fi
  done
}

# push_modules imports and installs every changed module and records each in $state/modules
# (dir, name, Takaro name, version, module id, version id, installation id; tab-separated).
push_modules() {
  local dir name tname version id version_id inst tmp
  : >"$state/modules"
  [[ -f $app/dist/scripts/module-to-json.js ]] || (cd "$app" && npm run build >&2)
  tmp=$(mktemp -d)
  for dir in $(changed_modules); do
    name=$(jq -r .name "$app/modules/$dir/module.json")
    version=$(jq -r .version "$app/modules/$dir/module.json")
    tname=$MODULE_PREFIX$name
    node "$app/dist/scripts/module-to-json.js" "$app/modules/$dir" "$tmp/export.json" >&2
    jq --arg n "$tname" '.name = $n' "$tmp/export.json" >"$tmp/import.json"
    delete_module "$tname"
    call POST /module/import "@$tmp/import.json"
    call POST /module/search "$(jq -nc --arg n "$tname" '{filters: {name: [$n]}}')"
    id=$(jq -r --arg n "$tname" '[.data[] | select(.name == $n)][0].id' <<<"$body")
    version_id=$(jq -r --arg n "$tname" --arg v "$version" '[.data[] | select(.name == $n)][0].versions[] | select(.tag == $v) | .id' <<<"$body")
    [[ -n $version_id ]] || die "module $tname has no version $version after import"
    call POST /module/installation/ "$(jq -nc --arg v "$version_id" --arg gs "$gs" '{versionId: $v, gameServerId: $gs, userConfig: "{}", systemConfig: "{}"}')"
    inst=$(jq -r '.data.id' <<<"$body")
    echo "env.sh: installed $tname $version ($id) on $gs" >&2
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$dir" "$name" "$tname" "$version" "$id" "$version_id" "$inst" >>"$state/modules"
  done
  rm -rf "$tmp"
}

remove_pushed_modules() {
  local tname
  [[ -f $state/modules ]] || return 0
  while IFS=$'\t' read -r _ _ tname _; do
    delete_module "$tname"
  done <"$state/modules"
  rm -f "$state/modules"
}

# write_tk writes bin/tk: the instance's values baked in, the wrapper itself from .factory/tk.sh.
write_tk() {
  local facts_json=$1
  mkdir -p "$state/bin"
  {
    echo '#!/usr/bin/env bash'
    echo "# Written by .factory/env.sh for the Takaro environment in $state; see .factory/tk.sh."
    printf 'API=%q\nKEY_FILE=%q\nREQUEST_LOG=%q\n' "$API" "$FACTORY_SECRET_TAKARO_DOMAIN_KEY_FILE" "$state/factory-requests.jsonl"
    printf 'GS=%q\nPERSONA=%q\nPLAYER=%q\nPLAYER_GAME_ID=%q\nCURSOR=%q\nFACTS=%q\n' \
      "$gs" "$persona" "$player" "$player_game_id" "$cursor" "$facts_json"
    sed '1,/^# --- tk ---$/d' "$base/.factory/tk.sh"
  } >"$state/bin/tk"
  chmod 0700 "$state/bin/tk"
}

cursor=
bring_up() {
  local t0 t1 t2 facts modules versions tnames
  t0=$(date +%s%3N)
  ensure_domain
  ensure_server
  ensure_player
  uninstall_all
  delete_listings
  reset_player
  t1=$(date +%s%3N)
  push_modules
  t2=$(date +%s%3N)
  call GET "/simulator/events/cursor?gameServerId=$gs"
  cursor=$(jq -r '.data.seq' <<<"$body")
  modules=$(cut -f2 "$state/modules" | paste -sd, -)
  versions=$(cut -f4 "$state/modules" | paste -sd, -)
  tnames=$(cut -f3 "$state/modules" | paste -sd, -)
  facts=$(jq -nc --arg gs "$gs" --arg sn "$SERVER_NAME" --arg p "$persona" --arg pn "$PERSONA_NAME" \
    --arg pl "$player" --arg pg "$player_game_id" --arg m "${modules:-none}" --arg v "${versions:-none}" \
    --arg t "${tnames:-none}" \
    '{gameServerId: $gs, gameServerName: $sn, personaId: $p, personaName: $pn, playerId: $pl,
      playerGameId: $pg, module: $m, version: $v, takaroModule: $t}')
  write_tk "$facts"
  jq -nc --arg api "$API" --argjson facts "$facts" --argjson setup $((t1 - t0)) --argjson push $((t2 - t1)) \
    '{urls: {api: $api}, facts: $facts, bins: {tk: "bin/tk"}, timings: {domain_setup: $setup, module_push: $push}}' >&3
}

verb=${1:-}
case $verb in
  up)
    [[ $# -eq 3 ]] || die "usage: env.sh up <app-dir> <state-dir>"
    app=$(cd "$2" && pwd) state=$(cd "$3" && pwd)
    printf '%s\n' "$app" >"$state/app"
    exec 3>&1 1>&2
    load_key
    bring_up ;;
  reset)
    [[ $# -eq 2 ]] || die "usage: env.sh reset <state-dir>"
    state=$(cd "$2" && pwd)
    app=$(<"$state/app")
    exec 3>&1 1>&2
    load_key
    remove_pushed_modules
    bring_up ;;
  health)
    [[ $# -eq 2 ]] || die "usage: env.sh health <state-dir>"
    load_key
    call GET /me
    call GET /simulator/gameserver
    [[ $(jq -r '.data.status.observedState' <<<"$body") == identified ]] || die "simulated server is not identified" ;;
  down)
    [[ $# -eq 2 ]] || die "usage: env.sh down <state-dir>"
    state=$2
    [[ -d $state ]] || exit 0
    if [[ -z ${FACTORY_SECRET_TAKARO_DOMAIN_KEY_FILE:-} || ! -r ${FACTORY_SECRET_TAKARO_DOMAIN_KEY_FILE:-} ]]; then
      echo "env.sh: down without the Takaro key: cleaning the state dir only; the domain keeps what up pushed until the next up" >&2
    else
      load_key
      remove_pushed_modules
      req GET /simulator/gameserver
      if [[ $status -lt 400 ]]; then
        gs=$(jq -r '.data.gameServer.id // empty' <<<"$body")
        [[ -z $gs ]] || delete_listings
      fi
    fi
    rm -rf "${state:?}/bin" "$state/modules" "$state/app" ;;
  *)
    die "usage: env.sh up <app-dir> <state-dir> | health <state-dir> | reset <state-dir> | down <state-dir>" ;;
esac
