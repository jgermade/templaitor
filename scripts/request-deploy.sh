#!/usr/bin/env bash
# Asks a deploymatic server (https://github.com/jgermade/deploymatic) to deploy a released version, and waits for
# the result. Runs in GitHub Actions with `id-token: write`: the job proves who it is with its OIDC token, so there
# is no secret to keep.
#
#   DEPLOYMATIC_URL=https://deploy.example.com scripts/request-deploy.sh <version>
#
# DEPLOYMATIC_PROJECT and DEPLOYMATIC_ENVIRONMENT default to "templaitor" and "production";
# DEPLOYMATIC_TIMEOUT is the most seconds to wait (900) and DEPLOYMATIC_INTERVAL the seconds between checks (10).
set -euo pipefail

version="${1:?usage: request-deploy.sh <version>}"
url="${DEPLOYMATIC_URL:?DEPLOYMATIC_URL is not set}"
url="${url%/}"
[[ "$url" == https://* || "$url" == http://127.0.0.1:* ]] || { echo "::error::DEPLOYMATIC_URL must be an https:// URL"; exit 1; }
: "${ACTIONS_ID_TOKEN_REQUEST_URL:?the job needs the permission id-token: write}"

# A token lives for a few minutes and works once: each request asks for its own
call() {
  local token
  token="$(curl -fsS --retry 3 -G -H "Authorization: bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" \
    --data-urlencode "audience=${url}" "$ACTIONS_ID_TOKEN_REQUEST_URL" | jq -er .value)" || return 1
  curl -sS -m 30 --fail-with-body -H "Authorization: Bearer ${token}" "$@"
}

body="$(jq -cn --arg v "$version" --arg p "${DEPLOYMATIC_PROJECT:-templaitor}" --arg e "${DEPLOYMATIC_ENVIRONMENT:-production}" \
  '{project: $p, environment: $e, version: $v}')"
answer="$(call -H 'Content-Type: application/json' -d "$body" "$url/v1/deploys")" \
  || { echo "::error::deploymatic refused the deploy: ${answer}"; exit 1; }
id="$(jq -er '.id | numbers' <<< "$answer")" || { echo "::error::unexpected answer: ${answer}"; exit 1; }
echo "Deploy ${id} of ${version} requested"

deadline=$((SECONDS + ${DEPLOYMATIC_TIMEOUT:-900}))
last=""
while (( SECONDS < deadline )); do
  sleep "${DEPLOYMATIC_INTERVAL:-10}"
  # a check that fails is tried again: the deploy goes on in the server
  answer="$(call "$url/v1/deploys/${id}")" || { echo "Check failed, trying again"; continue; }
  status="$(jq -r .status <<< "$answer")"
  [[ "$status" == "$last" ]] || echo "Status: ${status}"
  last="$status"
  case "$status" in
    succeeded) exit 0 ;;
    failed|canceled) echo "::error::Deploy ${id} ${status}"; jq . <<< "$answer"; exit 1 ;;
  esac
done
echo "::error::Deploy ${id} is still ${last:-unknown} after ${DEPLOYMATIC_TIMEOUT:-900} s"
exit 1
