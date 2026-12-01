#!/usr/bin/env bash
# feedback-cli: a narrow wrapper around the Heardback review API, for scheduled agent runs.
#
# Why a wrapper: agent permission systems are right to block an agent that sends a bearer token
# to an arbitrary URL. This script fixes the URL, validates every id, reads the token from the
# environment at run time (it never appears in the command line or the transcript), and exposes
# five verbs. Allow exactly this command in the agent's permission settings, e.g. a rule like
# "Bash(feedback-cli *)", and keep generic curl blocked.
#
# Install: copy to /usr/local/bin/feedback-cli (chmod 755) from the environment's setup script,
# with FEEDBACK_API set below or in the environment, and FEEDBACK_ROUTINE_TOKEN as a secret.
#
#   feedback-cli list [status]        GET  /api/feedback/reports?status=<status, default new>
#   feedback-cli get ID               GET  /api/feedback/reports/ID
#   feedback-cli shot ID              GET  /api/feedback/reports/ID/shot, saved to a temp file; prints the path
#   feedback-cli patch ID 'JSON'      PATCH /api/feedback/reports/ID
#   feedback-cli log 'JSON'           POST /api/feedback/reports (log a request on someone's behalf)
#
# Each call prints the body, then "HTTP <code>". Exit 3: token not set. Exit 2: bad arguments.
set -euo pipefail
B="${FEEDBACK_API:-https://app.example.com/api/feedback/reports}"
T="${FEEDBACK_ROUTINE_TOKEN:-}"
[ -n "$T" ] || { echo "FEEDBACK_ROUTINE_TOKEN not set" >&2; exit 3; }
[[ "$B" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/[A-Za-z0-9/_-]*$ ]] || { echo "FEEDBACK_API must be an https URL" >&2; exit 2; }
ok() { [[ "${1:-}" =~ ^[0-9]{1,18}$ ]] || { echo "bad id" >&2; exit 2; }; }
json() { [ -n "${1:-}" ] && [ "${#1}" -le 20000 ] || { echo "JSON body required" >&2; exit 2; }; }
C=(curl -sS --max-time 60 --proto '=https' -w '\nHTTP %{http_code}\n' -H @-)
hdr() { printf 'Authorization: Bearer %s\n' "$T"; }   # header on stdin, so the token is not in argv
case "${1:-}" in
  list)  S="${2:-new}"; [[ "$S" =~ ^(new|known|planned|fixed|closed)$ ]] || exit 2; hdr | "${C[@]}" "$B?status=$S" ;;
  get)   ok "${2:-}"; hdr | "${C[@]}" "$B/$2" ;;
  shot)  ok "${2:-}"; O="$(mktemp -t "feedback-shot-$2-XXXX")"; hdr | "${C[@]}" -o "$O" "$B/$2/shot"; echo "$O" ;;
  patch) ok "${2:-}"; json "${3:-}"; hdr | "${C[@]}" -X PATCH -H 'Content-Type: application/json' --data-raw "$3" "$B/$2" ;;
  log)   json "${2:-}"; hdr | "${C[@]}" -X POST -H 'Content-Type: application/json' --data-raw "$2" "$B" ;;
  *) echo "usage: feedback-cli list [status] | get ID | shot ID | patch ID 'JSON' | log 'JSON'" >&2; exit 2 ;;
esac
