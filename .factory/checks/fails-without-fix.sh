#!/usr/bin/env bash
# Factory `script:` check: a bug fix must come with a module test that fails without the fix.
#
# Runs from the run's base commit (so a change cannot weaken it) with cwd = the step's workspace (the
# change, no .git) and FACTORY_SOURCE_DIR = the pristine base tree (no .git, no node_modules).
# For a `bug` ticket it finds the module-VM test files the change added or edited
# (modules/<name>/test/vm/*.test.ts), runs them against a copy of the base tree with every changed
# file under modules/*/test/ laid over it (at least one test must fail), then in the workspace (all
# must pass). Any other ticket kind passes with a note. Findings go to FACTORY_FINDINGS_FILE.
set -euo pipefail

base=$FACTORY_SOURCE_DIR
work=$PWD

findings() { # findings <message> <evidence>; no arguments writes an empty list
  node -e '
    const [message, evidence] = process.argv.slice(1);
    const findings = message ? [{ id: "F1", severity: "blocking", message, ...(evidence && { evidence }) }] : [];
    require("fs").writeFileSync(process.env.FACTORY_FINDINGS_FILE, JSON.stringify({ findings }));
  ' -- "$@"
}

fail() {
  echo "fails-without-fix: FAIL: $1"
  findings "$1" "${2:-}"
  exit 1
}

kind=$(node -p 'JSON.parse(require("fs").readFileSync(process.env.FACTORY_INPUTS_FILE, "utf8")).ticket.kind || ""')
if [[ $kind != bug ]]; then
  echo "fails-without-fix: ticket kind is '${kind}', not bug: nothing to prove"
  findings
  exit 0
fi

changed=()   # every added or edited file under modules/*/test/
tests=()     # the added or edited test files among them
while IFS= read -r -d '' f; do
  f=${f#./}
  cmp -s "$f" "$base/$f" && continue
  changed+=("$f")
  [[ $f =~ ^modules/[^/]+/test/vm/[^/]+\.test\.ts$ ]] && tests+=("$f")
done < <(find modules -path 'modules/*/test/*' -type f -print0)

((${#tests[@]})) || fail "bug ticket, but the change adds or edits no module test (modules/<name>/test/vm/*.test.ts)"

for t in "${tests[@]}"; do
  module=${t%%/test/*}
  [[ -f $base/$module/module.json ]] || fail "$t belongs to $module, which the base does not have: a bug fix changes an existing module"
done

run_tests() { # run_tests <dir> <log>; prints the failures only (no dot lines)
  local rc
  (cd "$1" && node --experimental-vm-modules --test --test-timeout=60000 --test-reporter=dot "${tests[@]}") >"$2" 2>&1 && rc=0 || rc=$?
  grep -v '^[.X]*$' "$2" | head -c 6000 || true
  return "$rc"
}

echo "fails-without-fix: tests: ${tests[*]}"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -a "$base/." "$tmp/base"
ln -s "$work/node_modules" "$tmp/base/node_modules"
for f in "${changed[@]}"; do
  mkdir -p "$tmp/base/$(dirname "$f")"
  cp "$f" "$tmp/base/$f"
done

echo "--- on the base (must fail):"
if run_tests "$tmp/base" "$tmp/base.log"; then
  fail "the new or edited tests pass on the base without the fix, so they do not prove it: ${tests[*]}"
fi

echo "--- on the change (must pass):"
if ! run_tests "$work" "$tmp/change.log"; then
  fail "the new or edited tests fail on the change: ${tests[*]}" "$(grep -v '^[.X]*$' "$tmp/change.log" | tail -c 2000)"
fi

echo "fails-without-fix: PASS: fails on base, passes on change"
findings
