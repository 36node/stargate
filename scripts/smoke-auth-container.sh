#!/usr/bin/env bash
set -euo pipefail
: "${AUTH_SMOKE_DATABASE_URL:?Set the PostgreSQL URL reachable from inside Docker}"
container="stargate-auth-smoke-${RANDOM}"
port="${AUTH_SMOKE_PORT:-19528}"
export AUTH_API_KEY="auth-smoke-api-key-01234567890123456789"
export AUTH_SMOKE_ENDPOINT="http://127.0.0.1:${port}"
cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run -d --name "$container" --add-host=host.docker.internal:host-gateway \
  -p "127.0.0.1:${port}:9528" \
  -e "AUTH_DATABASE_URL=${AUTH_SMOKE_DATABASE_URL}" \
  -e AUTH_API_KEY \
  -e AUTH_JWT_SECRET=auth-smoke-jwt-key-01234567890123456789 \
  -e AUTH_CREDENTIAL_SECRET=auth-smoke-credential-key-01234567890123456789 \
  "${AUTH_SMOKE_IMAGE:-stargate-auth:local}" >/dev/null
for attempt in $(seq 1 40); do
  if curl -fsS "${AUTH_SMOKE_ENDPOINT}/health/ready" >/dev/null; then break; fi
  if [ "$attempt" = 40 ]; then docker logs "$container"; exit 1; fi
  sleep 0.25
done
test "$(docker exec "$container" id -u)" != "0"
node scripts/smoke-auth-package.mjs
printf '%s\n' 'Container non-root runtime and packaged SDK smoke: passed'
