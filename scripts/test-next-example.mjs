import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createStargateClient } from '../packages/stargate-sdk/dist/index.js';

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
assert(databaseUrl && new URL(databaseUrl).pathname.endsWith('_test'), 'Use an isolated *_test database');
const children = [];
let logs = '';
let passed = 0;
const port = async () => {
  const server = createServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve)); return value;
};
const start = (args, extra) => {
  const child = spawn(process.execPath, args, { env: { ...process.env, AUTH_ENV_FILE: '/dev/null', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-12000); });
  children.push(child); return child;
};
const ready = async (url, child) => {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) throw new Error(`Process exited before ${url}: ${logs}`);
    try { if ((await fetch(url)).ok) return; } catch {}
    await delay(250);
  }
  throw new Error(`Timeout starting ${url}: ${logs}`);
};
const check = async (name, fn) => { await fn(); passed++; console.log(`PASS ${name}`); };
const apiKey = 'next-e2e-api-key-01234567890123456789';
const ns = `next-e2e-${Date.now()}`;
let sdk;
const appDirectory = resolve(process.env.NEXT_EXAMPLE_DIR ?? "apps/next-example");
try {
  const servicePort = await port();
  const endpoint = `http://127.0.0.1:${servicePort}`;
  const serviceEnv = { AUTH_DATABASE_URL: databaseUrl, AUTH_API_KEY: apiKey, AUTH_JWT_SECRET: 'next-e2e-jwt-key-01234567890123456789', AUTH_CREDENTIAL_SECRET: 'next-e2e-credential-key-01234567890123456789', AUTH_ACCESS_TOKEN_TTL: '1', AUTH_PORT: String(servicePort), AUTH_HOST: '127.0.0.1' };
  const migration = start(['apps/stargate/dist/migrate.js'], serviceEnv);
  assert.equal((await once(migration, 'exit'))[0], 0, logs);
  const service = start(['apps/stargate/dist/main.js'], serviceEnv);
  await ready(`${endpoint}/health/ready`, service);
  sdk = createStargateClient({ endpoint, apiKey, ns });
  const other = createStargateClient({ endpoint, apiKey, ns: ns + '-other' });
  const password = 'next example initial password';
  const account = await sdk.accounts.create({ username: 'example', password });
  await other.accounts.create({ username: 'example', password });
  const appPort = await port();
  const origin = `http://127.0.0.1:${appPort}`;
  const app = start([resolve(appDirectory, 'node_modules/next/dist/bin/next'), 'start', appDirectory, '--hostname', '127.0.0.1', '--port', String(appPort)], { STARGATE_ENDPOINT: endpoint, STARGATE_API_KEY: apiKey, STARGATE_NS: ns, APP_ORIGIN: origin, NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production' });
  await ready(origin, app);
  if (process.argv.includes('--preview')) {
    console.log(`Preview: ${origin} | test user: example | test password: ${password}`);
    await new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
    throw new Error('PREVIEW_COMPLETE');
  }
  const request = (path, { method = 'GET', cookie, body, source = origin } = {}) => fetch(origin + path, {
    method, redirect: 'manual',
    headers: { ...(source ? { Origin: source } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let cookie;
  let session;
  const login = async (p = password) => {
    const res = await request('/api/session', { method: 'POST', body: { login: 'example', password: p } });
    assert.equal(res.status, 200);
    cookie = res.headers.get('set-cookie').split(';')[0];
    session = (await res.json()).session;
    return res;
  };
  await check('anonymous session and protected RSC redirect', async () => {
    assert.deepEqual(await (await request('/api/session')).json(), { session: null });
    const res = await request('/dashboard'); assert.equal(res.status, 307); assert.equal(res.headers.get('location'), '/login');
  });
  await check('reject cross-origin and missing-origin sign-in', async () => {
    for (const source of ['https://evil.test', null]) {
      const res = await request('/api/session', { method: 'POST', source, body: { login: 'example', password } });
      assert.equal(res.status, 403); assert.equal(res.headers.get('set-cookie'), null);
    }
  });
  await check('invalid credentials do not establish a session', async () => {
    const res = await request('/api/session', { method: 'POST', body: { login: 'example', password: 'invalid password' } });
    assert.equal(res.status, 401); assert.equal(res.headers.get('set-cookie'), null);
  });
  await check('sign-in returns safe identity and HttpOnly SameSite cookie', async () => {
    const res = await login();
    assert.match(res.headers.get('set-cookie'), /HttpOnly/i); assert.match(res.headers.get('set-cookie'), /SameSite=lax/i);
    assert.equal(session.accountId, account.id); assert.equal(session.ns, ns);
    assert.deepEqual(Object.keys(session).sort(), ['accountId', 'expiresAt', 'ns', 'sessionId']);
  });
  await check('authenticated RSC renders without credentials or cookie mutation', async () => {
    const res = await request('/dashboard', { cookie }); assert.equal(res.status, 200);
    const html = await res.text(); assert(html.includes(account.id)); assert(!html.includes(apiKey)); assert(!html.includes(cookie.split('=')[1]));
    assert.equal(res.headers.get('set-cookie'), null);
  });
  await check('session stays valid after access-token expiry without extending lifetime', async () => {
    await delay(1200);
    const res = await request('/api/session', { cookie });
    assert.deepEqual((await res.json()).session, session); assert.equal(res.headers.get('set-cookie'), null);
    assert.match(res.headers.get('cache-control'), /no-store/);
  });
  await check('tampered and cross-namespace refresh keys fail closed', async () => {
    const foreign = await other.login({ login: 'example', password });
    for (const key of ['tampered', foreign.refreshKey]) {
      const bad = `${cookie.split('=')[0]}=${key}`;
      assert.deepEqual(await (await request('/api/session', { cookie: bad })).json(), { session: null });
    }
  });
  await check('mutations require the application origin and a live session', async () => {
    assert.equal((await request('/api/session', { method: 'DELETE', cookie, source: 'https://evil.test' })).status, 403);
    assert.equal((await request('/api/password', { method: 'POST', body: { currentPassword: password, newPassword: 'next new long password' } })).status, 401);
  });
  const newPassword = 'next example updated password';
  await check('password change keeps this session and revokes other sessions', async () => {
    const second = await sdk.login({ login: 'example', password });
    const res = await request('/api/password', { method: 'POST', cookie, body: { currentPassword: password, newPassword } });
    assert.equal(res.status, 204);
    assert((await (await request('/api/session', { cookie })).json()).session);
    await assert.rejects(sdk.refresh({ refreshKey: second.refreshKey }), { code: 'REFRESH_INVALID' });
  });
  await check('logout clears the cookie and immediately revokes the old one', async () => {
    const res = await request('/api/session', { method: 'DELETE', cookie }); assert.equal(res.status, 204);
    assert.match(res.headers.get('set-cookie'), /Max-Age=0/);
    assert.deepEqual(await (await request('/api/session', { cookie })).json(), { session: null });
    assert.equal((await request('/api/session', { method: 'DELETE', cookie })).status, 204);
  });
  await check('explicit session revocation immediately rejects protected requests', async () => {
    await login(newPassword); await sdk.sessions.revoke(account.id, session.sessionId);
    assert.deepEqual(await (await request('/api/session', { cookie })).json(), { session: null });
  });
  await check('disabled account immediately loses the Next session', async () => {
    await login(newPassword); await sdk.accounts.update(account.id, { active: false });
    assert.deepEqual(await (await request('/api/session', { cookie })).json(), { session: null });
    await sdk.accounts.update(account.id, { active: true });
  });
  await check('password reset immediately invalidates existing Next sessions', async () => {
    await login(newPassword); await sdk.accounts.resetPassword(account.id, password);
    assert.deepEqual(await (await request('/api/session', { cookie })).json(), { session: null });
  });
  await check('account deletion immediately invalidates existing Next sessions', async () => {
    await login(); await sdk.accounts.delete(account.id);
    assert.deepEqual(await (await request('/api/session', { cookie })).json(), { session: null });
  });
  await check('service outage is reported instead of silently becoming anonymous', async () => {
    service.kill('SIGTERM'); await once(service, 'exit');
    assert.equal((await request('/api/session', { cookie })).status, 503);
  });
  console.log(`Next.js production HTTP integration: ${passed} scenarios passed`);
} catch (error) {
  if (error.message !== 'PREVIEW_COMPLETE') { console.error(logs); throw error; }
} finally {
  // Disposable database only. Stop processes without touching any existing dev servers.
  for (const child of children.reverse()) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), delay(3000)]);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }
}
