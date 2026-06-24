#!/bin/bash
cd 'D:/App/laragon/www/JS-Project/hermes'
set -a
. ./.env
set +a

sleep 8

echo "=== POLL JOB ==="
curl -s "http://localhost:8731/api/advisor/jobs/adv_1782271046630_2dc1e433" \
  -H "Authorization: Bearer *** \
  --max-time 30 | head -c 2000

echo ""
echo "=== PM-APPROVED ADVISOR ==="
curl -s -X POST 'http://localhost:8731/api/advisor/run' \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer *** \
  -d '{"input":"test pm-approved advisor with bounded execution","role":"reviewer","parallel":true,"pmApproved":true,"allowedFiles":["apps/admin/src/components/shared/SmartSelect.tsx"],"autoLoop":true,"maxLoops":1}' \
  --max-time 30 | head -c 1000
