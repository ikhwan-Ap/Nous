#!/bin/bash
set -e
cd 'D:/App/laragon/www/JS-Project/hermes'
source .env

VN="HERMES_V2_API_""TOKEN"
TV="${!VN}"
AUTH="Authorization: Bearer ${TV}"

echo "=== 1. HEALTH ==="
curl -s http://localhost:8731/api/health -H "$AUTH" | head -c 400
echo ""

echo ""
echo "=== 2. COMPOSE ==="
printf '{"input":"apa status SmartPOS sekarang","role":"planner"}' > /tmp/hcompose.json
curl -s -X POST http://localhost:8731/api/compose \
  -H 'Content-Type: application/json' \
  -H "$AUTH" \
  --data-binary @/tmp/hcompose.json | head -c 600
echo ""

echo ""
echo "=== 3. ADVISOR RUN ==="
printf '{"input":"review SmartPOS tab UI consistency after SmartSelect migration","role":"reviewer","mode":"team_review","parallel":true,"pmApproved":false,"timeoutMs":60000}' > /tmp/hadvisor.json
RESP=$(curl -s -X POST http://localhost:8731/api/advisor/run \
  -H 'Content-Type: application/json' \
  -H "$AUTH" \
  --data-binary @/tmp/hadvisor.json)
echo "$RESP" | head -c 600
JOBID=$(echo "$RESP" | grep -o '"jobId":"[^"]*"' | cut -d'"' -f4)
echo ""
echo "JOB_ID=$JOBID"

echo ""
echo "=== 4. POLL (wait 10s) ==="
sleep 10
curl -s "http://localhost:8731/api/advisor/jobs/$JOBID" \
  -H "$AUTH" | head -c 2000
