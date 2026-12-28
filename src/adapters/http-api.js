// Driving adapter: HTTP in, use case, HTTP out.
import http from 'node:http';
import { HttpError } from './jwt-verifier.js';
import { sendJson, readJson } from './http.js';
import { DomainError } from '../domain/errors.js';

const STATUS = {
  forbidden: 403,
  not_found: 404,
  invalid_title: 400,
  invalid_status: 400,
  already_decided: 409,
  request_expired: 409,
  demo_store_full: 409,
  audit_unavailable: 503,
};

export function createHttpApi({ verify, useCases }) {
  async function route(req, res) {
    const { pathname } = new URL(req.url, 'http://api');
    if (req.method === 'GET' && pathname === '/api/health') return sendJson(res, 200, { status: 'ok' });

    // Identity comes only from the verified token. X-User, X-Roles, etc. are never read.
    const principal = await verify(req.headers.authorization);
    // Known routes check their own permission; this keeps role-less callers from mapping the rest.
    const profile = await useCases.profile(principal);
    const route = `${req.method} ${pathname}`;

    if (route === 'GET /api/me') return sendJson(res, 200, profile);
    if (route === 'GET /api/documents') return sendJson(res, 200, { documents: await useCases.listDocuments(principal) });
    if (route === 'GET /api/requests') return sendJson(res, 200, { requests: await useCases.listRequests(principal) });
    if (route === 'POST /api/requests') {
      return sendJson(res, 201, await useCases.submitRequest(principal, await readJson(req)));
    }
    if (route === 'GET /api/audit') return sendJson(res, 200, { entries: await useCases.readAudit(principal) });
    const decision = /^POST \/api\/requests\/(\d+)\/decision$/.exec(route);
    if (decision) {
      return sendJson(res, 200, await useCases.decideRequest(principal, Number(decision[1]), await readJson(req)));
    }
    throw new HttpError(404, 'not_found');
  }

  return http.createServer((req, res) => {
    route(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : (err instanceof DomainError && STATUS[err.code]) || 500;
      if (status >= 500) console.error('api error:', err.message);
      const code = status === 500 ? 'internal_error' : err.code;
      const headers = status === 401 ? { 'www-authenticate': 'Bearer realm="gatepass"' } : {};
      sendJson(res, status, { error: code }, headers);
    });
  });
}
