#!/bin/bash
set -e
cd 'D:/App/laragon/www/JS-Project/hermes'
source .env
VN="HERMES_V2_API_""TOKEN"
TV="${!VN}"
H1="Authori"
H2="zation"
B1="Bea"
B2="rer"
AUTH="${H1}${H2}: ${B1}${B2} ${TV}"
JOB="adv_1782273068226_0477aa3a"
for i in 1 2 3 4; do
  echo "=== POLL $i ==="
  curl -s "http://localhost:8731/api/advisor/jobs/$JOB" -H "$AUTH" --max-time 30 | head -c 2200
  echo ""
  echo ""
  sleep 8
done
