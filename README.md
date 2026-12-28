# GatePass 0.1

A small portal for **fictitious** documents and access requests, built to show a complete
local identity flow: Keycloak (OIDC / OAuth 2.0) → backend-for-frontend → Kong Gateway → API.

> Local demo only. It runs over plain HTTP, uses Keycloak development mode and ships throwaway
> credentials. Do not expose it to a network.

| Desktop | Mobile |
| --- | --- |
| ![Admin view on desktop](docs/screenshots/desktop.png) | <img src="docs/screenshots/mobile.png" alt="Admin view on mobile" width="260"> |

## Run it

Requirements: Docker with Compose v2. Ports `8000` and `8080` must be free on localhost.

```bash
docker compose up -d --build --wait
```

Open <http://localhost:8000> (use `localhost`, not `127.0.0.1`: redirect URIs are matched exactly).

| User | Password (fake) | Can do |
| --- | --- | --- |
| `demo-reader` | `fake-reader-pass` | Read general documents, create and view own requests |
| `demo-admin` | `fake-admin-pass` | Read all documents and requests, approve or reject |
| `demo-norole` | `fake-norole-pass` | Log in, then receive 403 |

The Keycloak console is at <http://localhost:8080> (`demo-console` / `fake-console-pass`).

Stop and discard all data:

```bash
docker compose down
```

## Test it

Requires Node.js 22 or later on the host.

```bash
npm ci
```

API authorization tests (no Docker needed):

```bash
npm test
```

End-to-end tests (the stack must be running):

```bash
npx playwright install chromium
```

```bash
npm run test:e2e
```

The end-to-end run rewrites `docs/screenshots/`. Recreate the stack first for clean data. It also
shortens the realm's token lifespan for a moment to obtain a real expired token, then restores it.

### What has been verified

| Check | Where | Evidence |
| --- | --- | --- |
| 401: missing, malformed, foreign key, `alg=none`, HS256, wrong issuer or audience, no `exp`, ID token, expired | `test/api.test.js` | Locally signed tokens |
| 403 / 200 by role, spoofed `X-Roles` ignored, input limits, 503 when keys are unavailable | `test/api.test.js` | Locally signed tokens |
| 200, 403, tampered and expired tokens issued by Keycloak | `test/e2e.test.js` | Running stack |
| Kong is in the path, API not published, 413 size limit | `test/e2e.test.js` | Running stack |
| PKCE required, wrong verifier and foreign redirect URI refused | `test/e2e.test.js` | Running stack |
| Login, cookie flags, CSRF origin check, logout, session replay, desktop and mobile layout | `test/e2e.test.js` | Headless Chromium |

**Not verified:**

- The image was built in a sandbox behind a TLS-intercepting proxy, so the build step needed an
  extra CA certificate. The `Dockerfile` exactly as committed has not been built end to end.
- Browsers other than Chromium, real mobile devices and screen readers.
- Docker Desktop on macOS or Windows.
- The rate limit firing (only its headers are checked), load, and behaviour during a Keycloak
  outage or signing-key rotation.
- No security audit or dependency scan has been done.

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant K as Kong :8000
    participant W as Web (BFF)
    participant KC as Keycloak :8080
    participant A as API

    B->>K: GET /auth/login
    K->>W: forward
    W-->>B: 303 to Keycloak with state, nonce, S256 challenge
    B->>KC: credentials
    KC-->>B: 302 to /auth/callback with one-time code
    B->>K: GET /auth/callback
    K->>W: forward
    W->>KC: code plus PKCE verifier
    KC-->>W: access token and ID token
    W-->>B: opaque HttpOnly session cookie
    B->>K: GET /bff/api/requests (cookie)
    K->>W: forward
    W->>K: GET /api/requests (Bearer token)
    K->>A: rate limit, strip identity headers
    A->>KC: fetch JWKS (cached)
    A->>A: verify signature, iss, aud, exp, roles
    A-->>B: 200, 401 or 403 (back through Kong and BFF)
    B->>K: POST /auth/logout
    K->>W: destroy server session
    W-->>B: 303 to Keycloak end-session
```

- **Identity** comes only from the verified access token. The API never reads identity or role
  headers. Kong strips the common ones as a second layer.
- **Roles** are client roles of `gatepass-api`, read from `resource_access`. The UI hides buttons
  for convenience; the API enforces the rules.
- **Tokens never reach the browser.** The BFF holds them in memory. Cookies are random identifiers,
  `HttpOnly`, `SameSite=Lax`, and expire with the access token (10 minutes at most). No refresh
  token is kept.
- **Networks:** the API shares a network with Kong and Keycloak only, so the web service cannot
  bypass the gateway. Kong and Keycloak bind to `127.0.0.1`.
- **Two Keycloak addresses:** the issuer is `http://localhost:8080/...` as the browser sees it;
  containers fetch tokens and keys from `http://keycloak:8080`.

## Design decisions

| Decision | Why | Alternatives |
| --- | --- | --- |
| **Keycloak** | Self-hosted, free, standard OIDC, roles and clients declared in one importable file | Auth0, Okta, Cognito: hosted and account-bound, outside a local no-cost demo. Authentik, Zitadel: viable. Ory: more assembly. Hand-written login: password storage and protocol risk |
| **Kong OSS, DB-less** | One declarative file for routing, rate limits, size limits and request IDs | Traefik, NGINX, Envoy: all viable. Envoy can validate JWTs from JWKS itself, at the cost of more verbose configuration |
| **JWT validation in the API** | Kong OSS's `jwt` plugin uses statically configured keys, and its `openid-connect` plugin is Enterprise. The API also keeps enforcing if the gateway is misconfigured | Edge validation in addition, with a gateway that supports JWKS |
| **BFF** | Tokens stay out of JavaScript-readable storage | SPA holding tokens: simpler, but XSS can steal them |
| **Public client with PKCE** | No secret to commit or distribute | Confidential client: preferable for a deployed BFF |
| **`openid-client` and `jose`** | Maintained protocol and JOSE libraries (MIT) rather than custom crypto | Framework middleware |

## Failures and limits

| Situation | Behaviour |
| --- | --- |
| Keycloak down | No new logins. Existing sessions work while the API's key cache (up to 10 minutes) and their token are valid, then 503 or 401 |
| Keys cannot be fetched | API answers 503, never "allow" |
| Signing key rotated | Unknown key IDs trigger a JWKS refetch, at most every 30 seconds |
| Logout, disabled user, role change | An access token already issued stays valid until it expires (up to 10 minutes). No introspection or back-channel logout |
| GatePass session expired | The Keycloak SSO session may still be open (15 minutes idle), so "Log in" can succeed without a password. On a shared computer, log out explicitly |
| `web` or `api` restarts | Sessions and requests are lost: both are in memory |
| Kong down | Everything on port 8000 is unavailable |

Other limits:

- Plain HTTP, so `Secure` cookies are off (`COOKIE_SECURE=false`).
- Cookies are not isolated by port: the browser also sends the GatePass cookie to `localhost:8080`.
- Kong's rate limit is per client IP (300/min). Calls from the BFF share one bucket.
- Image tags are pinned to a version, not a digest.
- The web service trusts its direct connection to Keycloak; it still verifies the ID token signature.

## Evolving to production

1. TLS everywhere, separate hostnames for app and identity, `COOKIE_SECURE=true` with `__Host-` cookies.
2. Keycloak in production mode with a managed database, MFA, backups and no imported demo users.
3. Confidential client; secrets from a secret manager.
4. Shared, encrypted session store; refresh token rotation; back-channel logout.
5. Persistent application data with per-record authorization and an audit trail.
6. Redundant gateway and services, shared rate-limit state, metrics, tracing and alerting.
7. Digest-pinned images, dependency and image scanning, and a review of Kong's and Keycloak's
   current support policies before choosing versions.

## Layout

```
src/        api.js (resource server), web.js (BFF), auth.js (token verification)
public/     responsive UI, no framework
kong/       declarative gateway configuration
keycloak/   demo realm import
test/       API and end-to-end tests
```

## Third-party software

Each component keeps its own license: `jose`, `openid-client`, `oauth4webapi` (MIT), Playwright
(Apache-2.0, tests only), Keycloak and Kong Gateway OSS (Apache-2.0, used as official images).
The code in this repository is under the [MIT License](LICENSE).
