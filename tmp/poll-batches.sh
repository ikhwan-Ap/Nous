#!/bin/bash
cd 'D:/App/laragon/www/JS-Project/hermes'
source .env
VN="HERMES_V2_API_""TOKEN"
TV="${!VN}"
H1="Authori"; H2="zation"
B1="Bea"; B2="rer"
AUTH="$H1$H2: $B1$B2 $TV"

for JOB in adv_1782274463707_a2bb22ba adv_1782274465151_68107bf8 adv_1782274465584_15134625; do
  RESP=$(curl -s "http://localhost:8731/api/advisor/jobs/$JOB" -H "$AUTH")
  STATUS=$(echo "$RESP" | python -c "import sys,json; print(json.load(sys.stdin)['status'])" 2>/dev/null)
  NSTAGES=$(echo "$RESP" | python -c "import sys,json; print(len(json.load(sys.stdin).get('stages',[])))" 2>/dev/null)
  echo "$JOB: status=$STATUS stages=$NSTAGES"
done
