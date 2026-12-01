#!/usr/bin/env bash
set -euo pipefail
test -s release-package/web/index.html
test -s release-package/backend/server.py
remote="${GITHUB_SERVER_URL:?}/${GITHUB_REPOSITORY:?}.git"
stage=$(mktemp -d "${RUNNER_TEMP:-/tmp}/vpn-release.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
auth=$(printf 'x-access-token:%s' "${GH_TOKEN:?}" | base64 | tr -d '\n')
echo "::add-mask::$auth"
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0="http.${GITHUB_SERVER_URL}/.extraheader"
export GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $auth"
export GIT_TERMINAL_PROMPT=0
git -C "$stage" init -q -b production-release
refs=$(git ls-remote "$remote" refs/heads/main refs/heads/production-release)
main=$(awk '$2 == "refs/heads/main" { print $1 }' <<< "$refs")
if [[ "$main" != "${GITHUB_SHA:?}" ]]; then
  echo 'A newer main commit exists; this older build will not deploy.'
  exit 0
fi
if [[ "$refs" == *refs/heads/production-release* ]]; then
  git -C "$stage" fetch --depth=1 --no-tags "$remote" refs/heads/production-release
  git -C "$stage" reset --soft FETCH_HEAD
fi
cp -R release-package/. "$stage/"
git -C "$stage" add --all
git -C "$stage" -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' commit -qm "Deploy $GITHUB_SHA"
git -C "$stage" push "$remote" HEAD:refs/heads/production-release
