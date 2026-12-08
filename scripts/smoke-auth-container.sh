#!/usr/bin/env bash
set -euo pipefail
: "${AUTH_SMOKE_DATABASE_URL:?Set the PostgreSQL URL reachable from inside Docker}"
container="stargate-auth-smoke-${RANDOM}"
port="${AUTH_SMOKE_PORT:-}"
export AUTH_API_KEY="auth-smoke-api-key-01234567890123456789"
cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
# The published runtime must initialize schema without a host Node/tsx installation.
for migration_run in 1 2; do
  docker run --rm --add-host=host.docker.internal:host-gateway \
    -e "AUTH_DATABASE_URL=${AUTH_SMOKE_DATABASE_URL}" \
    "${AUTH_SMOKE_IMAGE:-stargate-auth:local}" node dist/migrate.js
done
docker run -d --name "$container" --add-host=host.docker.internal:host-gateway \
  -p "127.0.0.1:${port}:9528" \
  -e "AUTH_DATABASE_URL=${AUTH_SMOKE_DATABASE_URL}" \
  -e AUTH_API_KEY \
  -e AUTH_JWT_SECRET=auth-smoke-jwt-key-01234567890123456789 \
  -e AUTH_CREDENTIAL_SECRET=auth-smoke-credential-key-01234567890123456789 \
  "${AUTH_SMOKE_IMAGE:-stargate-auth:local}" >/dev/null
export AUTH_SMOKE_ENDPOINT="http://$(docker port "$container" 9528/tcp)"
for attempt in $(seq 1 40); do
  if curl -fsS "${AUTH_SMOKE_ENDPOINT}/health/ready" >/dev/null; then break; fi
  if [ "$attempt" = 40 ]; then docker logs "$container"; exit 1; fi
  sleep 0.25
done
test "$(docker exec "$container" id -u)" != "0"
test "$(curl -s -o /dev/null -w '%{http_code}' "${AUTH_SMOKE_ENDPOINT}/health/live")" = "200"
docker exec "$container" node -e 'if (process.versions.node.split(".")[0] !== "24") process.exit(1); console.log(process.version)'
docker exec "$container" sh -ec '! command -v npm && ! command -v yarn && ! command -v pnpm && test ! -d /app/node_modules'
node scripts/smoke-auth-package.mjs
printf '%s\n' 'Container non-root runtime and packaged SDK smoke: passed'
