# GatePass 0.2 (Phase 2)

Evolution of [nt-r-software/gatepass](https://github.com/nt-r-software/gatepass) (imported at
`9cfa25e`, Git history preserved). Same product and stack, with a hexagonal core, a deny-by-default
policy, separate requests and decisions, expiry and an audit trail.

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
| `demo-admin` | `fake-admin-pass` | Read all documents, requests and audit; approve or reject others' requests |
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

Unit, port and HTTP contract, and local integration tests (no Docker needed):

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

| Check | Where |
| --- | --- |
| Deny by default, role matrix, maker-checker, expiry boundaries | `test/unit/` |
| Broken audit log or store, concurrent decisions, no id probing | `test/unit/` |
| Port contracts and HTTP status mapping | `test/contract/` |
| Token rejection (401), 403, 503, audit access, expiry over HTTP | `test/integration/` (locally signed tokens) |
| Keycloak tokens, Kong path, PKCE, cookies, CSRF, logout, desktop and mobile UI | `test/e2e/` (local Compose stack, headless Chromium) |

**Not verified:**

- The image was built in a sandbox behind a TLS-intercepting proxy, with a temporary Dockerfile
  that adds its CA. The committed `Dockerfile` has not been built as is.
- The CI workflow has never been run.
- Browsers other than Chromium, real mobile devices and screen readers.
- Docker Desktop on macOS or Windows.
- The rate limit firing, load, Keycloak outages and signing-key rotation.
- No security audit or dependency scan.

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

## Architecture

The same content is interactive at <http://localhost:8000/architecture>.

```mermaid
flowchart LR
    H[HTTP adapter] --> U[Use cases]
    J[JWT verifier] --> H
    U --> D[Domain: policy, requests, decisions]
    U --> P[[Ports]]
    M[In-memory adapters] -.implement.-> P
```

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> approved: admin, not the requester
    pending --> rejected: admin, not the requester
    pending --> expired: 72 h
    approved --> expired: 8 h
```

An approval is a record with a lifetime; it does not yet unlock any document.

| Endpoint | reader | admin |
| --- | --- | --- |
| `GET /api/me`, `GET /api/documents` | yes (general documents) | yes |
| `GET /api/requests` | own | all |
| `POST /api/requests` | yes | yes |
| `POST /api/requests/:id/decision` | 403 | yes, except own (403); decided or expired: 409 |
| `GET /api/audit` | 403 | yes |

Records: [ADR 1, hexagonal core](docs/adr/0001-hexagonal-core.md) ·
[ADR 2, deny by default](docs/adr/0002-deny-by-default-policy.md) ·
[ADR 3, requests, decisions and expiry](docs/adr/0003-requests-decisions-expiry.md) ·
[ADR 4, fail-closed audit](docs/adr/0004-fail-closed-audit.md)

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
| `web` or `api` restarts | Sessions, requests, decisions and audit are lost: all are in memory |
| Audit log fails or is full (1000 entries) | State changes answer 503; denials are still denied and may use at most half the log |
| Kong down | Everything on port 8000 is unavailable |

Other limits:

- Expiry is computed when read; lapsing writes no audit entry. Successful reads are not audited.
- The audit trail is not tamper-proof, and `failed` entries are best effort.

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
5. Durable adapters for the ports, with a transaction around audit and decision.
6. Redundant gateway and services, shared rate-limit state, metrics, tracing and alerting.
7. Digest-pinned images, dependency and image scanning, and a review of Kong's and Keycloak's
   current support policies before choosing versions.

## Layout

```
src/domain/       policy, request and decision rules (no dependencies)
src/application/  use cases and port definitions
src/adapters/     HTTP API, token verification, in-memory storage
src/api.js        composition root; src/web.js is the BFF
public/           portal and architecture screen, no framework
test/             unit, contract, integration, e2e
docs/adr/         decision records
```

CI (`.github/workflows/ci.yml`) is manual (`workflow_dispatch`), runs `npm test` only and deploys nothing.

## Third-party software

Each component keeps its own license: `jose`, `openid-client`, `oauth4webapi` (MIT), Playwright
(Apache-2.0, tests only), Keycloak and Kong Gateway OSS (Apache-2.0, used as official images).
The code in this repository is under the [MIT License](LICENSE).
