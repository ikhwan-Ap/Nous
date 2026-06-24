#!/bin/bash
cd 'D:/App/laragon/www/JS-Project/hermes'
set -a
. ./.env
set +a

# Store in local var
TOKEN=$(printenv HERMES_V2_API_TOKEN)

echo "=== POLL JOB ==="
curl -s "http://localhost:8731/api/advisor/jobs/adv_1782271046630_2dc1e433" \
  -H "Authorization: Bearer $TOKEN" \
  --max-time 10 | head -c 1500

echo ""
echo "=== PM-APPROVED ADVISOR ==="
curl -s -X POST 'http://localhost:8731/api/advisor/run' \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"input":"test pm-approved","role":"reviewer","pmApproved":true,"allowedFiles":["test.ts"],"maxLoops":1}' \
  --max-time 10 | head -c 800
