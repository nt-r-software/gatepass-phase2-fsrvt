// Access-token verification: the only place where the API decides who a caller is.
import { jwtVerify, createRemoteJWKSet, errors } from 'jose';

export class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function createVerifier({ issuer, audience, jwksUri }) {
  const jwks = createRemoteJWKSet(new URL(jwksUri), {
    cacheMaxAge: 10 * 60_000,
    cooldownDuration: 30_000,
    timeoutDuration: 3_000,
  });

  return async function verify(authorization) {
    const match = /^Bearer ([A-Za-z0-9\-_.]+)$/i.exec(authorization ?? '');
    if (!match) throw new HttpError(401, 'missing_token');
    let payload;
    try {
      ({ payload } = await jwtVerify(match[1], jwks, {
        issuer,
        audience,
        algorithms: ['RS256'],
        requiredClaims: ['exp', 'sub'],
        clockTolerance: 5,
      }));
    } catch (err) {
      if (err instanceof errors.JWTExpired) throw new HttpError(401, 'token_expired');
      // Key set unreachable or malformed is our failure, not the caller's.
      // jose reports a non-200 JWKS response as the generic JOSEError.
      if (!(err instanceof errors.JOSEError) || err instanceof errors.JWKSTimeout
        || err instanceof errors.JWKSInvalid || err.code === 'ERR_JOSE_GENERIC') {
        throw new HttpError(503, 'keys_unavailable');
      }
      throw new HttpError(401, 'invalid_token');
    }
    // Keycloak marks access tokens "Bearer"; ID and refresh tokens are refused.
    if (payload.typ !== 'Bearer') throw new HttpError(401, 'invalid_token');
    const roles = payload.resource_access?.[audience]?.roles;
    return {
      sub: payload.sub,
      username: String(payload.preferred_username ?? payload.sub),
      roles: Array.isArray(roles) ? roles.filter((r) => r === 'reader' || r === 'admin') : [],
    };
  };
}
