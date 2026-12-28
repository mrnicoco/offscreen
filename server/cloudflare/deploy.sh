#!/bin/sh
# Puts Offscreen online. It needs CLOUDFLARE_API_TOKEN, and OFFSCREEN_PASSWORD to open the studio.
# It never prints the account or the address, because this also runs where everybody can read along.
set -eu
api=https://api.cloudflare.com/client/v4
ask() { curl -sS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" "$@"; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

CLOUDFLARE_ACCOUNT_ID=$(ask "$api/accounts" | jq -r '.result[0].id // empty')
[ -n "$CLOUDFLARE_ACCOUNT_ID" ] || { echo "the token gives access to no account"; exit 1; }
export CLOUDFLARE_ACCOUNT_ID WRANGLER_SEND_METRICS=false
place=$(ask "$api/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/subdomain" | jq -r '.result.subdomain // empty')
[ -n "$place" ] || { echo "the account has no workers.dev address yet"; exit 1; }
quiet() { "$@" > "$work/log" 2>&1 || { sed "s/$CLOUDFLARE_ACCOUNT_ID/(account)/g; s/$place/(address)/g; s/[^ ]*@[^ ]*/(mail)/g" "$work/log"; exit 1; }; }

bucket=$(ask -o "$work/bucket" -w '%{http_code}' "$api/accounts/$CLOUDFLARE_ACCOUNT_ID/r2/buckets/offscreen")
case $bucket in
  200) ;;
  404) quiet npx wrangler r2 bucket create offscreen; echo "made the storage" ;;
  *) echo "the token can't use R2 (HTTP $bucket, code $(jq -r '.errors[0].code // "?"' "$work/bucket"))"; exit 1 ;;
esac

set --
[ ! -f ../ui/dist/index.html ] || set -- --assets ../ui/dist
if [ -n "${OFFSCREEN_PASSWORD:-}" ]; then
  [ "${#OFFSCREEN_PASSWORD}" -ge 12 ] || { echo "OFFSCREEN_PASSWORD needs 12 characters or more"; exit 1; }
  jq -n '{ OFFSCREEN_PASSWORD: env.OFFSCREEN_PASSWORD } + (if (env.ANTHROPIC_API_KEY // "") != "" then { ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY } else {} end)' > "$work/secrets.json"
  set -- "$@" --secrets-file "$work/secrets.json"
else echo "there is no OFFSCREEN_PASSWORD secret, so a studio without a password stays closed"; fi
quiet npx wrangler deploy "$@"
echo "deployed"

site=https://offscreen.$place.workers.dev
for try in 1 2 3 4 5 6 7 8 9 10 11 12; do  # the new version takes a moment to arrive everywhere
  code=$(curl -s -o "$work/page" -w '%{http_code}' "$site/" || true)
  [ -z "${OFFSCREEN_PASSWORD:-}" ] && [ "$code" = 503 ] && { echo "online, and waits for its password"; exit 0; }
  [ "$code" = 200 ] && grep -q 'Log in to your studio' "$work/page" && break
  sleep 5
done
[ "$code" = 200 ] || { echo "it does not answer as expected (HTTP $code)"; exit 1; }
[ -n "${OFFSCREEN_PASSWORD:-}" ] || { echo "online, with the password from before"; exit 0; }

# Goes in, and lets the engine answer, which shows that the database and the WebAssembly work there.
printf %s "$OFFSCREEN_PASSWORD" > "$work/password"
code=$(curl -s -o /dev/null -w '%{http_code}' -c "$work/cookies" --data-urlencode "password@$work/password" "$site/login")
[ "$code" = 303 ] || { echo "the login fails (HTTP $code)"; exit 1; }
curl -s -b "$work/cookies" "$site/api/catalogue" | jq -e .effects > /dev/null || { echo "the engine does not answer"; exit 1; }
curl -s -b "$work/cookies" "$site/api/projects" | jq -e 'type == "array"' > /dev/null || { echo "the projects can't be read"; exit 1; }
if [ -f ../ui/dist/program/version.txt ]; then
  setup=offscreen-plugins-setup.exe same=
  for try in 1 2 3 4 5 6 7 8 9 10 11 12; do  # the version from before may still answer, with an older program or none
    curl -s -b "$work/cookies" -o "$work/program" "$site/program/$setup" || true
    cmp -s "$work/program" "../ui/dist/program/$setup" && same=yes && break
    sleep 5
  done
  [ -n "$same" ] || { echo "the plugin program can't be downloaded"; exit 1; }
  echo "the plugin program is $(cat ../ui/dist/program/version.txt)"
fi
echo "online: the login, the engine and the projects answer"
