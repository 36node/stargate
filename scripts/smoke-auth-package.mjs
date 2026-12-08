import { mkdtemp,writeFile,rm,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
const version=JSON.parse(await readFile('packages/stargate-sdk/package.json','utf8')).version;
const directory=await mkdtemp(join(tmpdir(),'stargate-sdk-smoke-'));
try {
  await writeFile(join(directory,'package.json'),JSON.stringify({private:true,type:'module'}));
  execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund',resolve(`artifacts/36node-stargate-sdk-${version}.tgz`)],{cwd:directory,stdio:'pipe'});
  await writeFile(join(directory,'smoke.mjs'),`
import assert from 'node:assert/strict';
import { createStargateClient, StargateApiError } from '@36node/stargate-sdk';
const endpoint=process.env.AUTH_SMOKE_ENDPOINT;
assert(endpoint, 'AUTH_SMOKE_ENDPOINT is required');
const auth=createStargateClient({endpoint,apiKey:process.env.AUTH_API_KEY,ns:'package-smoke-'+Date.now()});
const unauthorized=createStargateClient({endpoint,apiKey:'invalid-api-key',ns:auth.ns});
await assert.rejects(unauthorized.accounts.create({phone:'13800000000',password:'smoke test password 123'}),error=>error instanceof StargateApiError && error.status===401);
const password='smoke test password 123';
const account=await auth.accounts.create({phone:'13800000000',password});
assert.equal(account.ns,auth.ns);
const tokens=await auth.login({login:account.phone,password});
assert.equal(tokens.accountId,account.id);
const renewed=await auth.refresh({refreshKey:tokens.refreshKey});
assert.equal(renewed.sessionId,tokens.sessionId);
await auth.changePassword(tokens.accessToken,{currentPassword:password,newPassword:'updated smoke password 456'});
await auth.logout(tokens.accessToken);
await assert.rejects(auth.refresh({refreshKey:tokens.refreshKey}),error=>error instanceof StargateApiError && error.code==='REFRESH_INVALID');
await auth.accounts.delete(account.id);
console.log('Standalone npm-installed SDK → Docker Auth → PostgreSQL: passed');
`);
  execFileSync(process.execPath,['smoke.mjs'],{cwd:directory,env:process.env,stdio:'inherit'});
} finally {await rm(directory,{recursive:true,force:true});}
