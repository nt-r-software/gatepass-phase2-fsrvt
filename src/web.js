// Backend-for-frontend: runs the Authorization Code + PKCE flow and keeps tokens
// server-side. The browser only ever holds opaque, HttpOnly cookies.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as oidc from 'openid-client';
import { HttpError } from './adapters/jwt-verifier.js';
import { sendJson, readJson } from './adapters/http.js';

const {
  PUBLIC_URL = 'http://localhost:8000',
  OIDC_ISSUER = 'http://localhost:8080/realms/gatepass',
  OIDC_INTERNAL_URL = 'http://keycloak:8080/realms/gatepass',
  OIDC_CLIENT_ID = 'gatepass-web',
  API_URL = 'http://kong:8000',
  COOKIE_SECURE = 'false',
  PORT = '3000',
} = process.env;

const LOGIN_TTL = 5 * 60_000;
const SESSION_MAX_TTL = 10 * 60_000;
const STORE_LIMIT = 500;

// Browser-facing URLs use the public issuer; server-to-server calls stay inside Docker.
const oidcConfig = new oidc.Configuration({
  issuer: OIDC_ISSUER,
  authorization_endpoint: `${OIDC_ISSUER}/protocol/openid-connect/auth`,
  end_session_endpoint: `${OIDC_ISSUER}/protocol/openid-connect/logout`,
  token_endpoint: `${OIDC_INTERNAL_URL}/protocol/openid-connect/token`,
  jwks_uri: `${OIDC_INTERNAL_URL}/protocol/openid-connect/certs`,
}, OIDC_CLIENT_ID, undefined, oidc.None());
oidc.allowInsecureRequests(oidcConfig); // Local HTTP only; see README.
oidc.enableNonRepudiationChecks(oidcConfig); // Verify the ID token signature too.

const logins = new Map();
const sessions = new Map();

function put(store, value, ttl) {
  const now = Date.now();
  for (const [key, entry] of store) if (entry.expires <= now) store.delete(key);
  if (store.size >= STORE_LIMIT) store.delete(store.keys().next().value);
  const key = randomBytes(32).toString('base64url');
  store.set(key, { ...value, expires: now + ttl });
  return key;
}

function get(store, key) {
  const entry = store.get(key);
  if (entry && entry.expires > Date.now()) return entry;
  store.delete(key);
  return undefined;
}

function cookies(req) {
  return Object.fromEntries((req.headers.cookie ?? '').split(';')
    .map((part) => part.trim().split('='))
    .filter((pair) => pair.length === 2));
}

function cookie(name, value, maxAgeSeconds, path = '/') {
  const secure = COOKIE_SECURE === 'true' ? '; Secure' : '';
  return `${name}=${value}; Path=${path}; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${secure}`;
}

function redirect(res, location, setCookie = []) {
  res.writeHead(303, { location, 'set-cookie': setCookie, 'cache-control': 'no-store' });
  res.end();
}

// CSRF defence on top of SameSite: state changes must come from our own origin.
function requireSameOrigin(req) {
  if (req.headers.origin !== PUBLIC_URL) throw new HttpError(403, 'bad_origin');
}

const assets = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/styles.css': ['styles.css', 'text/css'],
  '/architecture': ['architecture.html', 'text/html'],
  '/architecture.js': ['architecture.js', 'text/javascript'],
};

async function route(req, res) {
  const url = new URL(req.url, PUBLIC_URL);
  const path = url.pathname;

  if (req.method === 'GET' && assets[path]) {
    const [file, type] = assets[path];
    const body = await readFile(new URL(`../public/${file}`, import.meta.url));
    res.writeHead(200, {
      'content-type': `${type}; charset=utf-8`,
      'content-security-policy': `default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${new URL(OIDC_ISSUER).origin}`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'cache-control': 'no-cache',
    });
    return res.end(body);
  }

  if (req.method === 'GET' && path === '/auth/login') {
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const tx = put(logins, { verifier, state, nonce }, LOGIN_TTL);
    const target = oidc.buildAuthorizationUrl(oidcConfig, {
      redirect_uri: `${PUBLIC_URL}/auth/callback`,
      scope: 'openid profile',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state,
      nonce,
    });
    return redirect(res, target.href, [cookie('gp_login', tx, LOGIN_TTL / 1000, '/auth')]);
  }

  if (req.method === 'GET' && path === '/auth/callback') {
    const txKey = cookies(req).gp_login;
    const tx = get(logins, txKey);
    logins.delete(txKey); // single use
    const clearTx = cookie('gp_login', '', 0, '/auth');
    if (!tx) return redirect(res, '/?error=login_expired', [clearTx]);
    let tokens;
    try {
      tokens = await oidc.authorizationCodeGrant(oidcConfig, url, {
        pkceCodeVerifier: tx.verifier,
        expectedState: tx.state,
        expectedNonce: tx.nonce,
        idTokenExpected: true,
      });
    } catch (err) {
      console.error('login failed:', err.code ?? err.name);
      return redirect(res, '/?error=login_failed', [clearTx]);
    }
    // The session never outlives the access token. No refresh token is retained.
    const ttl = Math.min((tokens.expires_in ?? 60) * 1000, SESSION_MAX_TTL);
    sessions.delete(cookies(req).gp_session);
    const sid = put(sessions, { accessToken: tokens.access_token, idToken: tokens.id_token }, ttl);
    return redirect(res, '/', [clearTx, cookie('gp_session', sid, Math.floor(ttl / 1000))]);
  }

  const sid = cookies(req).gp_session;
  const session = get(sessions, sid);

  if (req.method === 'POST' && path === '/auth/logout') {
    requireSameOrigin(req);
    sessions.delete(sid);
    const target = oidc.buildEndSessionUrl(oidcConfig, {
      post_logout_redirect_uri: `${PUBLIC_URL}/`,
      ...(session ? { id_token_hint: session.idToken } : {}),
    });
    return redirect(res, target.href, [cookie('gp_session', '', 0)]);
  }

  if (path.startsWith('/bff/api/') && (req.method === 'GET' || req.method === 'POST')) {
    if (!session) throw new HttpError(401, 'not_logged_in');
    let body;
    if (req.method === 'POST') {
      requireSameOrigin(req);
      body = JSON.stringify(await readJson(req));
    }
    // Only our own Authorization header goes upstream; browser headers are dropped.
    const upstream = await fetch(new URL(path.slice('/bff'.length), API_URL), {
      method: req.method,
      headers: { authorization: `Bearer ${session.accessToken}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (upstream.status === 401) sessions.delete(sid);
    res.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    return res.end(await upstream.text());
  }

  throw new HttpError(404, 'not_found');
}

http.createServer((req, res) => {
  route(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 502;
    if (status >= 500) console.error('web error:', err.message);
    sendJson(res, status, { error: err instanceof HttpError ? err.code : 'upstream_error' });
  });
}).listen(Number(PORT));
