#!/bin/sh
set -eu
cd /app/scripts/lk1_unpaid_cancel_service
export STATE_DIRECTORY=/var/lib/padlhub-lk1-unpaid-shadow LK1_UNPAID_CANCEL_MODE=SHADOW
export LK1_UNPAID_CANCEL_TENANT=t LK1_UNPAID_CANCEL_COHORT_FROM=2024-01-01T00:00:00Z
export LK1_SHADOW_READONLY_URI=mongodb://localhost
mkdir -p -m 700 "$STATE_DIRECTORY" /run/credentials/lk1-unpaid-shadow.service
echo fixture > /run/credentials/lk1-unpaid-shadow.service/viva-token
chmod 600 /run/credentials/lk1-unpaid-shadow.service/viva-token
prod=/var/lib/padlhub-lk1-unpaid-cancel/scan-cursor.json
mkdir -p "$(dirname "$prod")"
echo original > "$prod"
worker() { node --import ./shadow_fixture.mjs shadow_147.mjs "$@"; }
reject() {
  result=0
  "$@" 2>/tmp/refused || result=$?
  test "$result" = 78
}
reject worker --mode ENFORCE_NEW
LK1_UNPAID_CANCEL_MODE=ENFORCE_NEW reject worker
LK1_UNPAID_CANCEL_CURSOR_FILE="$prod" reject worker
test ! -e "$STATE_DIRECTORY/scan-worker.lock"
HOLD_FIXTURE=1 node --import ./shadow_fixture.mjs shadow_147.mjs &
pid=$!
for i in $(seq 1 100); do
  if test -f /tmp/ready; then break; fi
  sleep 0.1
done
test -f /tmp/ready
reject worker
grep -qx SCAN_LOCK_HELD /tmp/refused
kill -KILL "$pid"
wait "$pid" || test "$?" = 137
worker | grep -Fx '{"mode":"SHADOW","counts":{"FREE/FREE_PENDING":1,"UNCLAIMED/ELIGIBLE":1}}'
cursor="$STATE_DIRECTORY/shadow-cursor.json"
test "$(stat -c %a "$cursor")" = 600
node -e 'const fs=require("fs"),f=process.argv[1],v=JSON.parse(fs.readFileSync(f));v.unclaimedAfterId="lk1-product:previous";fs.writeFileSync(f,JSON.stringify(v))' "$cursor"
RESUME_FIXTURE=1 worker
LK1_UNPAID_CANCEL_TENANT=other reject worker
mv "$cursor" "$STATE_DIRECTORY/saved"
ln -s "$prod" "$cursor"
reject worker
test "$(cat "$prod")" = original
echo SHADOW_TESTS_OK
