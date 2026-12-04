#!/bin/sh
# Test of the installed RPM: each command starts on a minimal checkout, serves the UI and answers the API.
#
# Usage: packaging/test-installed.sh [command ...]   (default: /usr/bin/smartmet-layer-editor /usr/bin/slayer)

set -eu
[ $# -gt 0 ] || set -- /usr/bin/smartmet-layer-editor /usr/bin/slayer

work=$(mktemp -d)
pid=
cleanup() { [ -z "$pid" ] || kill "$pid" 2>/dev/null || true; rm -rf "$work"; }
trap cleanup EXIT

conf=$work/conf
mkdir -p "$conf/dali/customers/demo/products"
printf '{ "title": "Demo", "views": [] }\n' > "$conf/dali/customers/demo/products/demo.json"

fail() { echo "FAIL: $*"; cat "$work/log" 2>/dev/null || true; exit 1; }

for cmd in "$@"; do
    "$cmd" --conf "$conf" --no-smartmet --no-watch --port 0 > "$work/log" 2>&1 &
    pid=$!
    url=
    for _ in $(seq 120); do
        url=$(grep -o 'http://127\.0\.0\.1:[0-9]*/?token=[A-Za-z0-9_-]*' "$work/log" | head -1 || true)
        [ -z "$url" ] || break
        kill -0 "$pid" 2>/dev/null || fail "$cmd exited"
        sleep 0.5
    done
    [ -n "$url" ] || fail "$cmd printed no URL"
    base=${url%%/?token=*}
    token=${url##*token=}
    curl -sf "$url" | grep -q '<div id="root">' || fail "$cmd: no UI at $base/"
    curl -sf -H "Authorization: Bearer $token" "$base/api/tree" | grep -q 'demo.json' || fail "$cmd: /api/tree does not list the product"
    [ "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/tree")" = 401 ] || fail "$cmd: /api/tree answers without the token"
    kill "$pid"; wait "$pid" 2>/dev/null || true; pid=
    echo "OK: $cmd"
done
