import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
const render=(extra=[],values={})=>execFileSync('helm',['template','stargate','deploy/helm/stargate','--set','existingSecret=auth-test','-f','-',...extra],{encoding:'utf8',input:JSON.stringify(values)});
const manifests=render().split(/^---\s*$/m);
const jobs=manifests.filter(v=>/^kind: Job$/m.test(v));
assert.equal(jobs.length,1);
assert.match(jobs[0],/name: stargate-db-migration-1/);
assert.match(jobs[0],/app.kubernetes.io\/component: migration/);
assert.match(jobs[0],/ttlSecondsAfterFinished: 3600/);
assert.match(jobs[0],/command: \[node, dist\/migrate.js\]/);
assert.doesNotMatch(jobs[0],/helm.sh\/hook/);
const service=manifests.find(v=>/^kind: Service$/m.test(v));
assert.match(service,/name: stargate/);
assert.match(service,/port: 9527/);
assert.match(service,/type: ClusterIP/);
assert.match(service,/app.kubernetes.io\/component: stargate/);
const deployment=manifests.find(v=>/^kind: Deployment$/m.test(v));
assert.match(deployment,/containerPort: 9528/);
assert.match(deployment,/app.kubernetes.io\/name: stargate/);
assert.match(render(['--set-string','podAnnotations.secret-revision=revision-2']),/secret-revision: revision-2/);
assert.match(deployment,/name: auth-test/);
assert.match(deployment,/runAsNonRoot: true/);
const environment=manifest=>manifest.slice(manifest.indexOf('          envFrom:'),manifest.includes('          readinessProbe:') ? manifest.indexOf('          readinessProbe:') : undefined).trimEnd();
assert.equal(environment(jobs[0]),environment(deployment));
assert.match(jobs[0],/backoffLimit: 2\n  activeDeadlineSeconds: 300/);
assert.doesNotMatch(jobs[0],/key: AUTH_DATABASE_URL/);
const sharedUrl='postgresql://auth:$(POSTGRES_PASSWORD)@pr-208-postgres:5432/auth';
const shared=render([],{
  env:{AUTH_DATABASE_URL:sharedUrl,AUTH_PORT:'9528'},
  envFrom:[{secretRef:{name:'shared-runtime'}},{configMapRef:{name:'database-settings'}}],
}).split(/^---\s*$/m);
const sharedJob=shared.find(v=>/^kind: Job$/m.test(v));
const sharedDeployment=shared.find(v=>/^kind: Deployment$/m.test(v));
assert.equal(environment(sharedJob),environment(sharedDeployment));
assert.ok(sharedJob.includes(sharedUrl));
assert.ok(sharedJob.indexOf('name: auth-test')<sharedJob.indexOf('name: shared-runtime'));
assert.ok(sharedJob.indexOf('name: shared-runtime')<sharedJob.indexOf('name: database-settings'));
assert.equal((sharedDeployment.match(/- name: AUTH_PORT/g)||[]).length,1);
const overrideUrl='postgresql://migration:$(MIGRATION_PASSWORD)@pr-208-postgres:5432/auth';
const overridden=render([],{
  env:{AUTH_DATABASE_URL:sharedUrl},
  envFrom:[{secretRef:{name:'shared-runtime'}}],
  migration:{env:{AUTH_DATABASE_URL:overrideUrl},envFrom:[{secretRef:{name:'migration-runtime'}}],backoffLimit:8,activeDeadlineSeconds:900},
}).split(/^---\s*$/m);
const overrideJob=overridden.find(v=>/^kind: Job$/m.test(v));
const overrideDeployment=overridden.find(v=>/^kind: Deployment$/m.test(v));
assert.ok(overrideJob.includes(overrideUrl));
assert.ok(!overrideJob.includes(sharedUrl));
assert.match(overrideJob,/backoffLimit: 8\n  activeDeadlineSeconds: 900/);
assert.ok(overrideJob.indexOf('name: shared-runtime')<overrideJob.indexOf('name: migration-runtime'));
assert.ok(overrideDeployment.includes(sharedUrl));
assert.ok(!overrideDeployment.includes(overrideUrl));
assert.doesNotMatch(overrideDeployment,/name: migration-runtime/);
assert.match(render(['--set','migration.backoffLimit=0']),/backoffLimit: 0/);
const digest='sha256:'+'a'.repeat(64);
assert.ok(render(['--set','image.digest='+digest]).includes('docker.io/36node/stargate@'+digest));
assert.throws(()=>execFileSync('helm',['template','stargate','deploy/helm/stargate'],{stdio:'pipe'}));
assert.equal(render(['--set','migration.enabled=false']).split(/^---\s*$/m).filter(v=>/^kind: Job$/m.test(v)).length,0);
const legacy=render(['--set','fullnameOverride=stargate-next','--set','selectorName=stargate-next','--set','selectorComponent=stargate-next']);
assert.match(legacy,/name: stargate-next/);
assert.match(legacy,/app.kubernetes.io\/component: stargate-next/);
console.log('Helm chart: shared environment, migration overrides/retries, service compatibility, secret requirement and digest pinning passed');
