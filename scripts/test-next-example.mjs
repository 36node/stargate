import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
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
// Short enough to observe expiry, long enough that back-to-back requests share one token.
const accessTtl = 3;
// Default: the service signs ES256 (and still accepts HS256) and the app fetches the public key.
// NEXT_E2E_JWT=hs256: the service signs HS256 and the app holds the same secret.
const symmetric = process.env.NEXT_E2E_JWT === 'hs256';
const jwtSecret = 'next-e2e-jwt-key-01234567890123456789';
const appDirectory = resolve(process.env.NEXT_EXAMPLE_DIR ?? "apps/next-example");
try {
  const servicePort = await port();
  const endpoint = `http://127.0.0.1:${servicePort}`;
  const serviceEnv = { AUTH_DATABASE_URL: databaseUrl, AUTH_API_KEY: apiKey, AUTH_JWT_SECRET: jwtSecret, ...(symmetric ? {} : { AUTH_JWT_PRIVATE_KEY: generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey }), AUTH_CREDENTIAL_SECRET: 'next-e2e-credential-key-01234567890123456789', AUTH_ACCESS_TOKEN_TTL: String(accessTtl), AUTH_PORT: String(servicePort), AUTH_HOST: '127.0.0.1' };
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
  const app = start([resolve(appDirectory, 'node_modules/next/dist/bin/next'), 'start', appDirectory, '--hostname', '127.0.0.1', '--port', String(appPort)], { STARGATE_ENDPOINT: endpoint, STARGATE_API_KEY: apiKey, STARGATE_NS: ns, APP_ORIGIN: origin, ...(symmetric ? { STARGATE_JWT_SECRET: jwtSecret } : { STARGATE_BEARER: 'jwks' }), NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production' });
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
  // Mirrors a browser: cookies are replaced or removed as responses set them.
  const jar = new Map();
  let cookie;
  let session;
  const header = (entries = jar) => [...entries].map(([name, value]) => `${name}=${value}`).join('; ') || undefined;
  const receive = res => {
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0];
      const name = pair.slice(0, pair.indexOf('='));
      const value = pair.slice(name.length + 1);
      if (value && !/Max-Age=0/i.test(line)) jar.set(name, value); else jar.delete(name);
    }
    cookie = header();
    return res;
  };
  const refreshName = () => [...jar.keys()].find(name => !name.endsWith('-access'));
  const refreshOnly = () => `${refreshName()}=${jar.get(refreshName())}`;
  const accessExpiry = () => delay(accessTtl * 1000 + 300);
  const current = async (cookies = cookie) => (await (await request('/api/session', { cookie: cookies })).json()).session;
  const login = async (p = password) => {
    jar.clear();
    const res = receive(await request('/api/session', { method: 'POST', body: { login: 'example', password: p } }));
    assert.equal(res.status, 200);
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
  await check('sign-in returns safe identity and two HttpOnly SameSite cookies', async () => {
    const res = await login();
    const lines = res.headers.getSetCookie(); assert.equal(lines.length, 2);
    for (const line of lines) { assert.match(line, /HttpOnly/i); assert.match(line, /SameSite=lax/i); }
    assert.equal(jar.size, 2); assert(jar.has(`${refreshName()}-access`));
    assert.equal(session.accountId, account.id); assert.equal(session.ns, ns);
    assert.deepEqual(Object.keys(session).sort(), ['accountId', 'expiresAt', 'ns', 'sessionId']);
  });
  await check('authenticated RSC renders from the access cookie without credentials or cookie mutation', async () => {
    const res = await request('/dashboard', { cookie }); assert.equal(res.status, 200);
    const html = await res.text(); assert(html.includes(account.id)); assert(!html.includes(apiKey));
    for (const value of jar.values()) assert(!html.includes(value));
    assert.equal(res.headers.get('set-cookie'), null);
  });
  await check('proxy refreshes after access-token expiry and slides the session expiry', async () => {
    await accessExpiry();
    const stale = cookie;
    const res = receive(await request('/api/session', { cookie }));
    const refreshed = (await res.json()).session;
    assert.equal(refreshed.sessionId, session.sessionId);
    assert(Date.parse(refreshed.expiresAt) > Date.parse(session.expiresAt), 'session expiry must slide');
    const lines = res.headers.getSetCookie(); assert.equal(lines.length, 2);
    const extended = lines.find(line => line.startsWith(`${refreshName()}=`));
    assert.equal(new Date(extended.match(/Expires=([^;]+)/i)[1]).getTime(), Math.floor(Date.parse(refreshed.expiresAt) / 1000) * 1000);
    assert.notEqual(cookie, stale);
    assert.match(res.headers.get('cache-control'), /no-store/);
    session = refreshed;
    // The refreshed access cookie serves the next page without another update.
    const page = await request('/dashboard', { cookie }); assert.equal(page.status, 200); assert.equal(page.headers.get('set-cookie'), null);
  });
  await check('a session cookie from before the upgrade is accepted and upgraded on a page request', async () => {
    const res = await request('/dashboard', { cookie: refreshOnly() }); assert.equal(res.status, 200);
    assert((await res.text()).includes(account.id));
    assert.equal(res.headers.getSetCookie().length, 2);
  });
  await check('tampered and cross-namespace cookies fail closed', async () => {
    const foreign = await other.login({ login: 'example', password });
    for (const key of ['tampered', foreign.refreshKey]) {
      const res = await request('/api/session', { cookie: `${refreshName()}=${key}` });
      assert.deepEqual(await res.json(), { session: null });
      assert.match(res.headers.get('set-cookie'), /Max-Age=0/);
    }
    const access = jar.get(`${refreshName()}-access`);
    for (const value of [`${access.slice(0, -2)}${access.endsWith('AA') ? 'BB' : 'AA'}`, 'v1.forged', access.slice(3)]) {
      assert.equal(await current(`${refreshName()}-access=${value}`), null);
    }
  });
  await check('mutations require the application origin and a live session', async () => {
    assert.equal((await request('/api/session', { method: 'DELETE', cookie, source: 'https://evil.test' })).status, 403);
    assert.equal((await request('/api/password', { method: 'POST', body: { currentPassword: password, newPassword: 'next new long password' } })).status, 401);
  });
  const newPassword = 'next example updated password';
  await check('password change keeps this session and revokes other sessions', async () => {
    const second = await sdk.login({ login: 'example', password });
    const res = receive(await request('/api/password', { method: 'POST', cookie, body: { currentPassword: password, newPassword } }));
    assert.equal(res.status, 204);
    assert(await current());
    await assert.rejects(sdk.refresh({ refreshKey: second.refreshKey }), { code: 'REFRESH_INVALID' });
  });
  await check('logout clears both cookies and revokes the session', async () => {
    const before = cookie; const key = refreshOnly();
    const res = await request('/api/session', { method: 'DELETE', cookie }); assert.equal(res.status, 204);
    const lines = res.headers.getSetCookie(); assert.equal(lines.length, 2);
    for (const line of lines) assert.match(line, /Max-Age=0/);
    receive(res); assert.equal(jar.size, 0);
    // The refresh key is dead at once; a replayed access cookie dies with its token.
    assert.equal(await current(key), null);
    await accessExpiry();
    assert.equal(await current(before), null);
    assert.equal((await request('/api/session', { method: 'DELETE', cookie: before })).status, 204);
  });
  // A client without cookies, such as a mini program: tokens come from the SDK.
  const bearer = (token, extra = {}) => fetch(origin + '/api/session', { redirect: 'manual', headers: { Authorization: `Bearer ${token}`, ...extra } });
  await check('a Bearer access token reads the session in a Route Handler without cookies', async () => {
    const tokens = await sdk.login({ login: 'example', password: newPassword });
    assert.equal(JSON.parse(Buffer.from(tokens.accessToken.split('.')[0], 'base64url')).alg, symmetric ? 'HS256' : 'ES256');
    const res = await bearer(tokens.accessToken);
    assert.deepEqual((await res.json()).session, { accountId: account.id, sessionId: tokens.sessionId, ns, expiresAt: new Date(tokens.accessTokenExpiresAt).toISOString() });
    assert.equal(res.headers.getSetCookie().length, 0, 'the Bearer path must not set cookies');
    // Another namespace's token is not a session here, and neither is a forged one.
    const foreign = await other.login({ login: 'example', password });
    assert.deepEqual(await (await bearer(foreign.accessToken)).json(), { session: null });
    assert.deepEqual(await (await bearer(tokens.accessToken.slice(0, -4) + 'AAAA')).json(), { session: null });
    // Verified locally: a revoked session is still accepted until its token expires.
    await sdk.sessions.revoke(account.id, tokens.sessionId);
    assert.equal((await (await bearer(tokens.accessToken)).json()).session.sessionId, tokens.sessionId);
    await accessExpiry();
    assert.deepEqual(await (await bearer(tokens.accessToken)).json(), { session: null });
  });
  await check('an invalid Bearer token is not rescued by a valid cookie, and the proxy leaves it alone', async () => {
    await login(newPassword);
    const res = await bearer('not-a-token', { Cookie: cookie });
    assert.deepEqual(await res.json(), { session: null });
    assert.equal(res.headers.getSetCookie().length, 0);
    // With only a refresh cookie the proxy would refresh; a Bearer request must not.
    const skipped = await bearer('not-a-token', { Cookie: refreshOnly() });
    assert.equal(skipped.headers.getSetCookie().length, 0);
    assert.deepEqual((await (await request('/api/session', { cookie })).json()).session.accountId, account.id);
    receive(await request('/api/session', { method: 'DELETE', cookie }));
  });
  // Revocation reaches a browser when its access token expires, not before.
  const revokedWithinOneTokenLifetime = async revoke => {
    await login(newPassword);
    const key = refreshOnly();
    await revoke();
    assert.equal(await current(key), null, 'the refresh key must stop working at once');
    await accessExpiry();
    const res = await request('/api/session', { cookie });
    assert.deepEqual(await res.json(), { session: null });
    assert.equal(res.headers.getSetCookie().length, 2);
    const page = await request('/dashboard', { cookie }); assert.equal(page.status, 307);
  };
  await check('explicit session revocation ends the Next session within one access-token lifetime', async () => {
    await revokedWithinOneTokenLifetime(() => sdk.sessions.revoke(account.id, session.sessionId));
  });
  await check('disabled account loses the Next session within one access-token lifetime', async () => {
    await revokedWithinOneTokenLifetime(() => sdk.accounts.update(account.id, { active: false }));
    await sdk.accounts.update(account.id, { active: true });
  });
  await check('password reset invalidates Next sessions within one access-token lifetime', async () => {
    await revokedWithinOneTokenLifetime(() => sdk.accounts.resetPassword(account.id, password));
  });
  await check('account deletion invalidates Next sessions within one access-token lifetime', async () => {
    await login(); const key = refreshOnly(); await sdk.accounts.delete(account.id);
    assert.equal(await current(key), null);
    await accessExpiry();
    assert.equal(await current(), null);
  });
  await check('service outage is reported where a session is needed, without signing users out', async () => {
    const survivor = await sdk.accounts.create({ username: 'survivor', password });
    jar.clear();
    receive(await request('/api/session', { method: 'POST', body: { login: 'survivor', password } }));
    service.kill('SIGTERM'); await once(service, 'exit');
    // A live access cookie keeps working: no request reaches the stopped service.
    assert.equal((await current()).accountId, survivor.id);
    await accessExpiry();
    const res = await request('/api/session', { cookie });
    assert.equal(res.status, 503); assert.equal(res.headers.get('set-cookie'), null);
    // Routes that need no session stay up, and the cookies are kept for recovery.
    const home = await request('/', { cookie }); assert.equal(home.status, 200); assert.equal(home.headers.get('set-cookie'), null);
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
