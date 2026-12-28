// API authorization tests. Tokens are signed with throwaway keys generated per run.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPair, exportJWK, SignJWT, UnsecuredJWT } from 'jose';
import { createApi } from '../../src/api.js';

const issuer = 'http://issuer.test/realms/gatepass';
const audience = 'gatepass-api';
let keys, otherKeys, jwksServer, jwksUri, api, base;

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

before(async () => {
  keys = await generateKeyPair('RS256');
  otherKeys = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  jwksServer = http.createServer((req, res) => res.end(JSON.stringify({ keys: [jwk] })));
  jwksUri = await listen(jwksServer);
  api = createApi({ issuer, audience, jwksUri });
  base = await listen(api);
});
after(() => { api.close(); jwksServer.close(); });

function token({ roles = ['reader'], sub = 'u1', iss = issuer, aud = audience, exp = '5m', typ = 'Bearer', key } = {}) {
  const jwt = new SignJWT({ typ, preferred_username: sub, resource_access: { [audience]: { roles } } })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(sub).setIssuer(iss).setAudience(aud);
  if (exp !== null) jwt.setExpirationTime(exp);
  return jwt.sign(key ?? keys.privateKey);
}

async function call(path, { bearer, url = base, method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(url + path, {
    method,
    headers: { ...headers, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json(), headers: res.headers };
}

test('401 without a token', async () => {
  const res = await call('/api/me');
  assert.equal(res.status, 401);
  assert.match(res.headers.get('www-authenticate'), /^Bearer/);
});

const rejected = {
  'garbage': async () => 'not-a-jwt',
  'foreign signing key': () => token({ key: otherKeys.privateKey }),
  'wrong issuer': () => token({ iss: 'http://evil.test' }),
  'wrong audience': () => token({ aud: 'another-api' }),
  'missing exp': () => token({ exp: null }),
  'ID token': () => token({ typ: 'ID' }),
  'unsigned (alg none)': async () => new UnsecuredJWT({ typ: 'Bearer' }).setSubject('u1').setIssuer(issuer).setAudience(audience).setExpirationTime('5m').encode(),
  'HS256': () => new SignJWT({ typ: 'Bearer' }).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).setSubject('u1').setIssuer(issuer).setAudience(audience).setExpirationTime('5m').sign(new Uint8Array(32)),
};
for (const [name, make] of Object.entries(rejected)) {
  test(`401 invalid token: ${name}`, async () => {
    const res = await call('/api/me', { bearer: await make() });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, 'invalid_token');
  });
}

test('401 expired token', async () => {
  const res = await call('/api/me', { bearer: await token({ exp: Math.floor(Date.now() / 1000) - 60 }) });
  assert.equal(res.status, 401);
  assert.equal(res.body.error, 'token_expired');
});

test('403 without a GatePass role, even with spoofed identity headers', async () => {
  const res = await call('/api/me', { bearer: await token({ roles: [] }), headers: { 'x-roles': 'admin', 'x-user': 'root' } });
  assert.equal(res.status, 403);
});

test('200 for a reader; restricted data and admin actions are denied', async () => {
  const bearer = await token();
  const headers = { 'x-roles': 'admin' };
  const me = await call('/api/me', { bearer, headers });
  assert.deepEqual(me.body, { username: 'u1', roles: ['reader'] });
  const docs = await call('/api/documents', { bearer, headers });
  assert.ok(docs.body.documents.every((d) => d.classification === 'general'));
  assert.deepEqual((await call('/api/requests', { bearer })).body.requests, []);
  const decide = await call('/api/requests/1/decision', { bearer, headers, method: 'POST', body: { status: 'approved' } });
  assert.equal(decide.status, 403);
});

test('200/201 for an admin, with input validation', async () => {
  const bearer = await token({ roles: ['admin'], sub: 'boss' });
  assert.equal((await call('/api/documents', { bearer })).body.documents.length, 3);
  assert.equal((await call('/api/requests', { bearer, method: 'POST', body: { title: 'x' } })).status, 400);
  assert.equal((await call('/api/requests', { bearer, method: 'POST', body: { title: 'y'.repeat(5000) } })).status, 413);
  assert.equal((await call('/api/requests', { bearer, method: 'POST', body: { title: 'Spare key' } })).status, 201);
  const decide = () => call('/api/requests/1/decision', { bearer, method: 'POST', body: { status: 'approved' } });
  assert.equal((await decide()).status, 200);
  assert.equal((await decide()).status, 409);
});

test('503, not 401, when the key set cannot be fetched', async () => {
  const down = http.createServer((req, res) => { res.statusCode = 500; res.end(); });
  const broken = createApi({ issuer, audience, jwksUri: await listen(down) });
  const res = await fetch(`${await listen(broken)}/api/me`, { headers: { authorization: `Bearer ${await token()}` } });
  assert.equal(res.status, 503);
  broken.close(); down.close();
});

test('own request cannot be approved; audit is admin-only and records denials', async () => {
  const boss = await token({ roles: ['admin'], sub: 'boss2' });
  const reader = await token();
  const mine = await call('/api/requests', { bearer: boss, method: 'POST', body: { title: 'My own key' } });
  const self = await call(`/api/requests/${mine.body.id}/decision`, { bearer: boss, method: 'POST', body: { status: 'approved' } });
  assert.equal(self.status, 403);
  assert.equal((await call('/api/audit', { bearer: reader })).status, 403);
  const { entries } = (await call('/api/audit', { bearer: boss })).body;
  assert.ok(entries.some((e) => e.outcome === 'denied' && e.reason === 'own_request'));
  assert.ok(entries.some((e) => e.outcome === 'denied' && e.action === 'audit:read'));
});

test('expiry and failing ports, end to end through HTTP', async () => {
  let now = Date.now();
  let auditDown = false;
  const server = createApi({ issuer, audience, jwksUri }, {
    clock: () => now,
    audit: { async append() { if (auditDown) throw new Error('disk'); }, async list() { return []; } },
  });
  const url = await listen(server);
  const bearer = await token({ roles: ['admin'], sub: 'boss3' });
  const decide = () => call('/api/requests/1/decision', { url, bearer, method: 'POST', body: { status: 'approved' } });
  const status = async () => (await call('/api/requests', { url, bearer })).body.requests[0].status;

  auditDown = true;
  assert.deepEqual((await decide()).body, { error: 'audit_unavailable' });
  assert.equal(await status(), 'pending');
  auditDown = false;
  assert.equal((await decide()).body.status, 'approved');
  now += 8 * 3600_000;
  assert.equal(await status(), 'expired');

  await call('/api/requests', { url, bearer: await token(), method: 'POST', body: { title: 'Spare key' } });
  now += 72 * 3600_000;
  const late = await call('/api/requests/2/decision', { url, bearer, method: 'POST', body: { status: 'approved' } });
  assert.deepEqual([late.status, late.body.error], [409, 'request_expired']);
  server.close();
});
