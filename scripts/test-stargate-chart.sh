#!/usr/bin/env bash
set -euo pipefail
: "${STARGATE_TEST_CONTEXT:?Choose an explicit local Kubernetes context}"
case "$STARGATE_TEST_CONTEXT" in
  orbstack|docker-desktop|minikube|kind-*) ;;
  *) echo 'This smoke test only accepts a local Kubernetes context.' >&2; exit 1 ;;
esac
namespace="stargate-smoke-${RANDOM}-${RANDOM}"
chart="${1:-deploy/helm/stargate}"
version="${STARGATE_TEST_VERSION:-0.2.0}"
kube=(kubectl --context "$STARGATE_TEST_CONTEXT" --namespace "$namespace")
"${kube[@]}" create namespace "$namespace" >/dev/null
cleanup() { "${kube[@]}" delete namespace "$namespace" --wait=false >/dev/null; }
trap cleanup EXIT
"${kube[@]}" run postgres --image=postgres:16-alpine --env=POSTGRES_DB=auth_test --env=POSTGRES_USER=auth --env=POSTGRES_PASSWORD=chart_test_only >/dev/null
"${kube[@]}" expose pod postgres --port=5432 >/dev/null
"${kube[@]}" wait --for=condition=Ready pod/postgres --timeout=120s
"${kube[@]}" create secret generic stargate-test \
  --from-literal=AUTH_DATABASE_URL=postgresql://auth:chart_test_only@postgres:5432/auth_test \
  --from-literal=AUTH_API_KEY=chart-test-api-key-01234567890123456789 \
  --from-literal=AUTH_JWT_SECRET=chart-test-jwt-key-01234567890123456789 \
  --from-literal=AUTH_CREDENTIAL_SECRET=chart-test-credential-key-01234567890123456789 >/dev/null
helm upgrade --install stargate "$chart" --version "$version" \
  --kube-context "$STARGATE_TEST_CONTEXT" --namespace "$namespace" \
  --set existingSecret=stargate-test --wait --wait-for-jobs --timeout 180s
"${kube[@]}" wait --for=condition=Complete job/stargate-db-migration-1 --timeout=120s
"${kube[@]}" exec deployment/stargate -- node --input-type=module -e '
import assert from "node:assert/strict";
const endpoint="http://stargate:9527";
assert.equal((await fetch(endpoint+"/health/ready")).status,200);
assert.equal((await fetch(endpoint+"/v1/accounts")).status,401);
const headers={"x-api-key":process.env.AUTH_API_KEY,"content-type":"application/json"};
const create=await fetch(endpoint+"/v1/accounts",{method:"POST",headers,body:JSON.stringify({username:"chart-example",password:"chart test long password"})});
assert.equal(create.status,201);
const login=await fetch(endpoint+"/v1/auth/login",{method:"POST",headers,body:JSON.stringify({login:"chart-example",password:"chart test long password"})});
assert.equal(login.status,200);
assert.equal(typeof (await login.json()).refreshKey,"string");
console.log("Helm Service, migration, credentials and account login: passed");'
helm upgrade stargate "$chart" --version "$version" \
  --kube-context "$STARGATE_TEST_CONTEXT" --namespace "$namespace" \
  --set existingSecret=stargate-test --set-string podAnnotations.secret-revision=revision-2 \
  --wait --wait-for-jobs --timeout 180s
"${kube[@]}" wait --for=condition=Complete job/stargate-db-migration-2 --timeout=120s
"${kube[@]}" rollout status deployment/stargate --timeout=120s
printf '%s\n' 'Helm install, schema migration, service login and upgrade: passed'
