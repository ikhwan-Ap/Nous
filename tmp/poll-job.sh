#!/bin/bash
cd 'D:/App/laragon/www/JS-Project/hermes'
source .env
VN="HERMES_V2_API_""TOKEN"
TV="${!VN}"
AUTH=*** Bearer ${TV}"
JOB="adv_1782273068226_0477aa3a"

for i in 1 2 3 4; do
  echo "=== POLL $i ==="
  curl -s "http://localhost:8731/api/advisor/jobs/$JOB" -H "$AUTH" | head -c 1800
  echo ""
  echo ""
  sleep 8
done
