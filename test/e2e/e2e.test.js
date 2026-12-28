// End to end against the running Compose stack: real Keycloak, Kong and browser.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';

const APP = 'http://localhost:8000';
const KEYCLOAK = 'http://localhost:8080';
const OIDC = `${KEYCLOAK}/realms/gatepass/protocol/openid-connect`;
const SHOTS = new URL('../../docs/screenshots/', import.meta.url).pathname;
let browser;

before(async () => { browser = await chromium.launch(); });
after(() => browser.close());

async function signIn(page, name) {
  await page.goto(APP);
  await page.getByRole('link', { name: 'Log in' }).click();
  await page.locator('#username').fill(`demo-${name}`);
  await page.locator('#password').fill(`fake-${name}-pass`);
  await page.locator('#kc-login').click();
  await page.waitForURL(`${APP}/`);
}

// Runs the same PKCE flow without a browser to obtain a real access token.
async function accessToken(name, wrongVerifier) {
  const jar = new Map();
  const verifier = randomBytes(32).toString('base64url');
  const redirectUri = `${APP}/auth/callback`;
  const query = new URLSearchParams({
    client_id: 'gatepass-web', response_type: 'code', scope: 'openid', redirect_uri: redirectUri,
    state: 's', nonce: 'n', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const form = await fetch(`${OIDC}/auth?${query}`);
  for (const c of form.headers.getSetCookie()) jar.set(c.split('=')[0], c.split(';')[0]);
  const action = /action="([^"]+)"/.exec(await form.text())[1].replaceAll('&amp;', '&');
  const posted = await fetch(action, {
    method: 'POST', redirect: 'manual',
    headers: { cookie: [...jar.values()].join('; ') },
    body: new URLSearchParams({ username: `demo-${name}`, password: `fake-${name}-pass` }),
  });
  const code = new URL(posted.headers.get('location')).searchParams.get('code');
  const exchange = (codeVerifier) => fetch(`${OIDC}/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'gatepass-web', redirect_uri: redirectUri, code, code_verifier: codeVerifier }),
  });
  const res = await exchange(wrongVerifier ?? verifier);
  if (wrongVerifier) return res.status;
  assert.equal(res.status, 200);
  return (await res.json()).access_token;
}

const me = (token, headers = {}) => fetch(`${APP}/api/me`, { headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });

test('gateway: the API is reached through Kong only', async () => {
  const res = await me();
  assert.equal(res.status, 401);
  assert.match(res.headers.get('via') ?? '', /kong/i);
  assert.ok(res.headers.get('x-request-id'));
  assert.ok(res.headers.get('ratelimit-limit'));
  await assert.rejects(fetch('http://localhost:3001/api/health'));
  const big = await fetch(`${APP}/api/requests`, { method: 'POST', body: 'x'.repeat(9000) });
  assert.equal(big.status, 413);
});

test('real tokens: 200, 403, tampered 401', async () => {
  const reader = await accessToken('reader');
  assert.equal((await me(reader)).status, 200);
  assert.equal((await me(await accessToken('norole'), { 'x-roles': 'admin' })).status, 403);
  const decide = await fetch(`${APP}/api/requests/1/decision`, {
    method: 'POST',
    headers: { authorization: `Bearer ${reader}`, 'content-type': 'application/json', 'x-roles': 'admin' },
    body: '{"status":"approved"}',
  });
  assert.equal(decide.status, 403);
  const [head, body, signature] = reader.split('.');
  const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
  assert.equal((await me(`${head}.${body}.${flipped}`)).status, 401);
});

test('real expired token is refused', async () => {
  const grant = await fetch(`${KEYCLOAK}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'demo-console', password: 'fake-console-pass' }),
  });
  const admin = (await grant.json()).access_token;
  const setLifespan = async (seconds) => {
    const res = await fetch(`${KEYCLOAK}/admin/realms/gatepass`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
      body: JSON.stringify({ accessTokenLifespan: seconds }),
    });
    assert.equal(res.status, 204);
  };
  await setLifespan(2);
  let token;
  try { token = await accessToken('reader'); } finally { await setLifespan(600); }
  await new Promise((resolve) => setTimeout(resolve, 9000)); // lifespan + 5s clock tolerance
  const res = await me(token);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'token_expired');
});

test('PKCE and redirect URI are enforced by Keycloak', async () => {
  assert.equal(await accessToken('reader', randomBytes(32).toString('base64url')), 400);
  const query = new URLSearchParams({ client_id: 'gatepass-web', response_type: 'code', scope: 'openid', redirect_uri: `${APP}/auth/callback` });
  const noPkce = await fetch(`${OIDC}/auth?${query}`, { redirect: 'manual' });
  assert.match(noPkce.headers.get('location') ?? '', /error=invalid_request/);
  query.set('redirect_uri', 'http://evil.example.test/callback');
  assert.equal((await fetch(`${OIDC}/auth?${query}`, { redirect: 'manual' })).status, 400);
});

test('browser: admin decides a request; desktop and mobile screenshots', async () => {
  const views = {
    desktop: { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 },
    mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  };
  for (const [name, options] of Object.entries(views)) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    await signIn(page, 'admin');
    await page.getByText('DOC-201').waitFor();
    await page.getByRole('button', { name: 'Approve' }).first().waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `${name} scrolls sideways`);
    await page.screenshot({ path: `${SHOTS}${name}.png`, fullPage: true });
    await page.getByRole('link', { name: 'Architecture & How it works' }).click();
    await page.getByRole('tab', { name: 'Approval' }).click();
    await page.getByRole('button', { name: 'Next step' }).click();
    await page.getByText('Step 2 of 4').waitFor();
    await page.getByText('Requests and decisions are separate records').click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} architecture scrolls sideways`);
    await page.screenshot({ path: `${SHOTS}architecture-${name}.png`, fullPage: true });
    await page.goto(APP);
    await page.getByRole('button', { name: 'Approve' }).first().waitFor();
    if (name === 'mobile') {
      await page.getByRole('button', { name: 'Approve' }).first().click();
      await page.locator('#requests .tag.approved').first().waitFor();
      await page.locator('#audit').getByText('requests:decide').first().waitFor();
    }
    await context.close();
  }
});

test('browser: reader login, cookie limits, request, logout', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await signIn(page, 'reader');
  await page.getByText('DOC-101').waitFor();
  assert.equal(await page.getByText('DOC-201').count(), 0);

  const session = (await context.cookies(APP)).find((c) => c.name === 'gp_session');
  assert.equal(session.httpOnly, true);
  assert.equal(session.sameSite, 'Lax');
  assert.ok(session.expires - Date.now() / 1000 <= 600);
  assert.ok(!session.value.includes('.'), 'cookie is opaque, not a JWT');
  assert.equal(await page.evaluate(() => document.cookie + localStorage.length + sessionStorage.length), '00');

  await page.getByLabel('New request').fill('<b>Parking permit</b>');
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.getByText('<b>Parking permit</b>').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Approve' }).count(), 0);

  const csrf = await fetch(`${APP}/bff/api/requests`, {
    method: 'POST',
    headers: { cookie: `gp_session=${session.value}`, origin: 'http://evil.example.test', 'content-type': 'application/json' },
    body: '{"title":"forged request"}',
  });
  assert.equal(csrf.status, 403);

  await page.getByRole('button', { name: 'Log out' }).click();
  await page.getByRole('link', { name: 'Log in' }).waitFor();
  const replay = await fetch(`${APP}/bff/api/me`, { headers: { cookie: `gp_session=${session.value}` } });
  assert.equal(replay.status, 401);
  // The Keycloak SSO session is gone too: logging in again asks for credentials.
  await page.getByRole('link', { name: 'Log in' }).click();
  await page.locator('#password').waitFor();
  await context.close();
});
